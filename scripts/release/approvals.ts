// Reads from a package's code every rule that decides when a call asks for approval, and says whether
// a later version asks at least as often. Kept apart from compare.ts because signing the update list
// runs before anything is installed, and this needs the TypeScript parser.
import ts from "typescript";

/** A rule this cannot follow. It never counts as asking as often as another. */
export const unreadable = "unreadable";

const wrappers = new Set(["withApprovals", "withApproval"]);
const helpers = new Set(["always", "toolAnnotations"]);
const isRuleName = (name: string) => name === "approval" || wrappers.has(name);

const printer = ts.createPrinter({ removeComments: true });

/** One spelling for a rule: no layout, no needless brackets, and the same name for the tool. */
const spelled = (rule: ts.Expression, file: ts.SourceFile): string => {
  const plain = (node: ts.Node) => printer.printNode(ts.EmitHint.Unspecified, node, file).replace(/\s+/gu, "");
  if (!ts.isArrowFunction(rule) || rule.parameters.length !== 1 || !ts.isIdentifier(rule.parameters[0]!.name) || ts.isBlock(rule.body)) return plain(rule);
  const parameter = rule.parameters[0]!;
  if (parameter.type !== undefined || parameter.initializer !== undefined || parameter.dotDotDotToken !== undefined) return plain(rule);
  const body = plain(ts.isParenthesizedExpression(rule.body) ? rule.body.expression : rule.body);
  return `(tool)=>${body.replace(new RegExp(`\\b${(parameter.name as ts.Identifier).text}\\b`, "gu"), "tool")}`;
};

const rulesOf = (source: string): string[] => {
  const file = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true);
  const rules: string[] = [];
  if ((file as unknown as { parseDiagnostics: ReadonlyArray<unknown> }).parseDiagnostics.length > 0) rules.push(unreadable);
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
    if (ts.isImportSpecifier(node)) {
      const imported = (node.propertyName ?? node.name).text;
      if (![imported, node.name.text].some((name) => isRuleName(name) || helpers.has(name))) return;
      const from = (node.parent.parent.parent.moduleSpecifier as ts.StringLiteral).text;
      if (imported !== node.name.text || !/^apps(\/|$)/u.test(from)) rules.push(unreadable);
      return;
    }
    if (ts.isPropertyAssignment(node)) {
      const name = ts.isComputedPropertyName(node.name) ? node.name.expression : node.name;
      if (ts.isComputedPropertyName(node.name)) visit(node.name);
      if ((ts.isIdentifier(name) && name === node.name) || ts.isStringLiteralLike(name))
        if (name.text === "approval") rules.push(spelled(node.initializer, file));
      return visit(node.initializer);
    }
    if (ts.isCallExpression(node)) {
      const called = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression;
      if (ts.isIdentifier(called) && wrappers.has(called.text)) {
        const last = node.arguments.at(-1);
        rules.push(last === undefined || ts.isSpreadElement(last) ? unreadable : spelled(last, file));
        if (ts.isPropertyAccessExpression(node.expression)) visit(node.expression.expression);
        node.arguments.forEach(visit);
        return;
      }
    }
    // Any other use may set or change a rule in a way this does not follow.
    if (ts.isIdentifier(node) && isRuleName(node.text)) rules.push(unreadable);
    if (ts.isIdentifier(node) && helpers.has(node.text) && (node.parent as Partial<ts.NamedDeclaration>).name === node && !ts.isPropertyAccessExpression(node.parent)) rules.push(unreadable);
    if (ts.isStringLiteralLike(node) && isRuleName(node.text) && ts.isElementAccessExpression(node.parent)) rules.push(unreadable);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return rules;
};

/** Every rule in a package's code, without its layout. */
export const approvalRules = (texts: ReadonlyArray<string>) => texts.flatMap(rulesOf).sort();

const always = /^always\(\)$/u;
/** Rules one call shows: ask always, or ask when the tool makes changes. */
const plainRules = [
  always,
  /^\(tool\)=>tool\.kind==="mutation"\?always\(\):undefined$/u,
  /^\(tool\)=>toolAnnotations\(tool\)\?\.readOnlyHint===true\?undefined:always\(\)$/u,
];

/**
 * Whether calls ask for approval at least as often. A rule that looks at anything but the kind of
 * tool, such as its name or input, cannot be judged from outside.
 */
export const asksAtLeastAsMuch = (before: ReadonlyArray<string>, after: ReadonlyArray<string>) => {
  if (![...before, ...after].every((rule) => plainRules.some((plain) => plain.test(rule)))) return false;
  const left = [...after];
  for (const rule of before) {
    const at = left.indexOf(rule);
    if (at < 0) return false;
    left.splice(at, 1);
  }
  return left.every((rule) => always.test(rule));
};
