// With neither q nor limit, SerpApi's Locations API answers with its whole list, a 66 MB file, and
// it reads a q of spaces as none. So q must have text, and a limit is always sent.
export const locationsQuery = ({ q, limit }: { q: string; limit?: number }) => {
  if (q.trim() === "") throw new Error("q is blank. Pass one or more words of a place name, such as Austin.");
  return { q, limit: limit ?? 10 };
};
