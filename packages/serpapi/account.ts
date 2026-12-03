import { isRecord } from "./catalog.ts";

// The Account API echoes the API key back. It stays out of the result.
export const withoutKey = (account: unknown) => {
  if (!isRecord(account)) return account;
  const { api_key: _key, ...rest } = account;
  return rest;
};
