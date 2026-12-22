// Rules Factory's spec leaves out, by operationId. Each is appended to the operation's summary,
// which Executor shows as the tool's description (TDD D4, PRD D5). Found live by the prototype.

const featureGate404 = "A 404 here means the feature isn't enabled for your organization (Enterprise or selected organizations only).";
const bothSecretLists = "Send both upsert and delete; use an empty list for the one you don't need.";
const deprecatedTemplates = "Deprecated by Factory; every plan answers 403.";

export const notes: Readonly<Record<string, string>> = {
  createComputer: "Send an environment (source) or a remoteUser; one of them is required.",
  startAutomationSetupSession: "Works only on an automation created with deferScaffold: true and still being set up.",
  getMessages: "Pages run newest first.",
  getComputerMetrics: "Computers connected through Remote Control answer 400.",
  getAutomation: "Answers 404 for a webhook-triggered automation, and may for one bound to a computer; updateAutomation still works by id.",
  listAutomations:
    "Leaves out webhook- and automation-triggered automations unless includeWebhookTriggers or includeAutomationTriggers is true, and may leave out one bound to a computer.",
  updateComputerSecrets: bothSecretLists,
  updateOrganizationComputerSecrets: bothSecretLists,
  listOrganizationSignInEvents: featureGate404,
  getSharedUserLimits: featureGate404,
  setSharedUserLimits: featureGate404,
  listAutomationMemory: featureGate404,
  editAutomationMemory: featureGate404,
  getAutomationMemoryFile: featureGate404,
  listAutomationSkills: featureGate404,
  editAutomationSkill: featureGate404,
  getAutomationSkillFile: featureGate404,
  updateAutomationRunOutcome: "Needs a run id, which Factory's run lists don't return today; a session id answers 404.",
  listUserOrganizations: "Takes only a Factory sign-in token; every API key gets 401.",
  listMachineTemplates: deprecatedTemplates,
  createMachineTemplate: deprecatedTemplates,
  getMachineTemplate: deprecatedTemplates,
  updateMachineTemplate: deprecatedTemplates,
  deleteMachineTemplate: deprecatedTemplates,
};
