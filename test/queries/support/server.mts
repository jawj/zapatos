export const serverUrl = process.env.TEST_DB_URL ?? 'postgresql://localhost/postgres';

export const urlForDatabase = (database: string) => {
  const url = new URL(serverUrl);
  url.pathname = `/${database}`;
  return url.href;
};
