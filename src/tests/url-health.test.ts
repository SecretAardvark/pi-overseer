import { describe, expect, test } from 'bun:test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkUrls, loadUrlsFromFile, renderTable } from '../url-health';

describe('url-health CLI', () => {
  test('checks valid URLs with injected fetch and renders a table', async () => {
    const fetcher = async (url: string) => ({
      status: url.endsWith('/ok') ? 200 : 404,
      ok: url.endsWith('/ok'),
    });

    const results = await checkUrls(['https://example.test/ok', 'https://example.test/missing'], fetcher, () => 1000);

    expect(results).toEqual([
      { url: 'https://example.test/ok', status: 200, ok: true, responseTimeMs: 0 },
      { url: 'https://example.test/missing', status: 404, ok: false, responseTimeMs: 0 },
    ]);
    expect(renderTable(results)).toContain('url | status | ok | response time ms');
    expect(renderTable(results)).toContain('https://example.test/ok | 200 | true | 0');
  });

  test('rejects invalid JSON input', async () => {
    const file = await tempFile('{not json');

    await expect(loadUrlsFromFile(file)).rejects.toThrow('Invalid JSON');
  });

  test('records failed fetches without throwing', async () => {
    const results = await checkUrls(['https://example.test/fail'], async () => {
      throw new Error('connection refused');
    }, () => 42);

    expect(results).toEqual([
      { url: 'https://example.test/fail', status: 'FETCH_ERROR', ok: false, responseTimeMs: 0 },
    ]);
  });

  test('loads URLs from a JSON array', async () => {
    const file = await tempFile(JSON.stringify(['https://example.test/ok']));

    await expect(loadUrlsFromFile(file)).resolves.toEqual(['https://example.test/ok']);
  });
});

async function tempFile(contents: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'url-health-'));
  const file = join(dir, 'urls.json');
  await writeFile(file, contents, 'utf8');
  return file;
}
