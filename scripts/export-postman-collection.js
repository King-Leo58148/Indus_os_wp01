const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const COLLECTION_DIR = path.join(
  __dirname,
  '..',
  'postman',
  'collections',
  'Indus OS - WP-01 Phase 1 (Auth, Users & Health)',
);
const OUT_FILE = path.join(
  __dirname,
  '..',
  'postman',
  'Indus OS - WP-01 Phase 1 (Auth, Users & Health).postman_collection.json',
);

function readYaml(filePath) {
  return yaml.load(fs.readFileSync(filePath, 'utf8'));
}

function buildUrl(urlString, queryParams) {
  const [base, queryString] = urlString.split('?');
  const segments = base.split('/').filter(Boolean);
  const host = [segments[0]]; // {{baseUrl}}
  const pathSegments = segments.slice(1);

  let query;
  if (queryParams && queryParams.length > 0) {
    query = queryParams.map((q) => ({
      key: q.key,
      value: q.value,
      ...(q.disabled ? { disabled: true } : {}),
    }));
  } else if (queryString) {
    query = queryString.split('&').map((pair) => {
      const [key, value = ''] = pair.split('=');
      return { key, value };
    });
  }

  return {
    raw: urlString,
    host,
    path: pathSegments,
    ...(query ? { query } : {}),
  };
}

function buildHeaders(headers) {
  if (!headers) return [];
  return Object.entries(headers).map(([key, value]) => ({
    key,
    value: String(value),
    type: 'text',
  }));
}

function buildBody(body) {
  if (!body) return undefined;
  if (body.type === 'json') {
    return {
      mode: 'raw',
      raw: body.content,
      options: { raw: { language: 'json' } },
    };
  }
  if (body.type === 'formdata') {
    return {
      mode: 'formdata',
      formdata: body.content.map((entry) => {
        if (entry.type === 'file') {
          return { key: entry.key, type: 'file', src: entry.src };
        }
        return { key: entry.key, value: entry.value, type: 'text' };
      }),
    };
  }
  return undefined;
}

function buildEvents(scripts) {
  if (!scripts || scripts.length === 0) return undefined;
  return scripts.map((s) => ({
    listen: s.type === 'afterResponse' ? 'test' : 'prerequest',
    script: {
      type: s.language || 'text/javascript',
      exec: s.code.split('\n'),
    },
  }));
}

function buildRequestItem(filePath) {
  const data = readYaml(filePath);
  const item = {
    name: data.name,
    request: {
      method: data.method,
      header: buildHeaders(data.headers),
      url: buildUrl(data.url, data.queryParams),
    },
  };
  if (data.description) {
    item.request.description = data.description;
  }
  const body = buildBody(data.body);
  if (body) {
    item.request.body = body;
  }
  const events = buildEvents(data.scripts);
  if (events) {
    item.event = events;
  }
  return { order: data.order ?? 0, item };
}

function buildFolder(folderPath, folderName) {
  const resourcesDefPath = path.join(folderPath, '.resources', 'definition.yaml');
  let order = 0;
  let name = folderName;
  if (fs.existsSync(resourcesDefPath)) {
    const def = readYaml(resourcesDefPath);
    order = def.order ?? 0;
    name = def.name ?? folderName;
  }

  const requestFiles = fs
    .readdirSync(folderPath)
    .filter((f) => f.endsWith('.request.yaml'))
    .map((f) => buildRequestItem(path.join(folderPath, f)))
    .sort((a, b) => a.order - b.order)
    .map((r) => r.item);

  return { order, item: { name, item: requestFiles } };
}

function main() {
  const topDef = readYaml(path.join(COLLECTION_DIR, '.resources', 'definition.yaml'));

  const entries = fs.readdirSync(COLLECTION_DIR, { withFileTypes: true });
  const folders = entries
    .filter((e) => e.isDirectory() && e.name !== '.resources')
    .map((e) => buildFolder(path.join(COLLECTION_DIR, e.name), e.name))
    .sort((a, b) => a.order - b.order)
    .map((f) => f.item);

  const collection = {
    info: {
      name: topDef.name,
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    item: folders,
    variable: (topDef.variables || []).map((v) => ({ key: v.key, value: v.value })),
  };

  fs.writeFileSync(OUT_FILE, JSON.stringify(collection, null, 2));
  console.log(`Wrote ${OUT_FILE}`);

  let totalRequests = 0;
  folders.forEach((f) => {
    totalRequests += f.item.length;
  });
  console.log(`${folders.length} folders, ${totalRequests} requests`);
}

main();
