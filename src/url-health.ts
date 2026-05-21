import { readFile } from 'node:fs/promises';

export type UrlHealthResult = {
  url: string;
  status: number | 'FETCH_ERROR';
  ok: boolean;
  responseTimeMs: number;
};

type FetchLike = (url: string) => Promise<{ status: number; ok: boolean }>;
type Now = () => number;

export async function loadUrlsFromFile(path: string): Promise<string[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error('Invalid JSON');
    }
    throw error;
  }

  if (!Array.isArray(parsed) || !parsed.every((value) => typeof value === 'string')) {
    throw new Error('Expected JSON array of URL strings');
  }

  return parsed;
}

export async function checkUrls(urls: string[], fetcher: FetchLike = fetch, now: Now = Date.now): Promise<UrlHealthResult[]> {
  const results: UrlHealthResult[] = [];

  for (const url of urls) {
    const started = now();
    try {
      const response = await fetcher(url);
      results.push({ url, status: response.status, ok: response.ok, responseTimeMs: now() - started });
    } catch {
      results.push({ url, status: 'FETCH_ERROR', ok: false, responseTimeMs: now() - started });
    }
  }

  return results;
}

export function renderTable(results: UrlHealthResult[]): string {
  return [
    'url | status | ok | response time ms',
    '--- | --- | --- | ---',
    ...results.map((result) => `${result.url} | ${result.status} | ${result.ok} | ${result.responseTimeMs}`),
  ].join('\n');
}

export async function main(argv = process.argv): Promise<void> {
  const filePath = argv[2];
  if (!filePath) {
    throw new Error('Usage: url-health <urls.json>');
  }

  const urls = await loadUrlsFromFile(filePath);
  const results = await checkUrls(urls);
  console.log(renderTable(results));
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
