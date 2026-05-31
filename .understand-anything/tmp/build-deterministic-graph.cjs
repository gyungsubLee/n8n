#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const root = process.cwd();
const uaDir = path.join(root, '.understand-anything');
const intermediateDir = path.join(uaDir, 'intermediate');
const scan = JSON.parse(fs.readFileSync(path.join(intermediateDir, 'scan-result.json'), 'utf8'));
const commitHash = process.argv[2] || 'unknown';

const now = new Date().toISOString();
const files = scan.files;
const fileByPath = new Map(files.map((file) => [file.path, file]));

const nodeTypeFor = (file) => {
  if (file.fileCategory === 'docs') return 'document';
  if (file.fileCategory === 'config') return 'config';
  if (file.fileCategory === 'infra') {
    if (file.path.startsWith('.github/workflows/')) return 'pipeline';
    if (file.language === 'terraform') return 'resource';
    return 'service';
  }
  if (file.fileCategory === 'data') {
    if (['graphql', 'protobuf', 'prisma', 'sql'].includes(file.language)) return 'schema';
    return 'file';
  }
  return 'file';
};

const idFor = (file) => `${nodeTypeFor(file)}:${file.path}`;

const displayName = (filePath) => filePath.split('/').pop() || filePath;

const layerRules = [
  {
    id: 'layer:workflow-runtime',
    name: 'Workflow Runtime',
    description: 'Core workflow execution, shared runtime primitives, and workflow SDK packages.',
    match: (p) =>
      p.startsWith('packages/workflow/') ||
      p.startsWith('packages/core/') ||
      p.startsWith('packages/@n8n/workflow-sdk/'),
  },
  {
    id: 'layer:backend-and-cli',
    name: 'Backend and CLI',
    description: 'n8n server, CLI commands, API handlers, modules, and backend application services.',
    match: (p) => p.startsWith('packages/cli/') || p.startsWith('packages/@n8n/cli/'),
  },
  {
    id: 'layer:frontend-ui',
    name: 'Frontend UI',
    description: 'Editor UI, design system, chat UI, Vue components, stores, and browser-side packages.',
    match: (p) => p.startsWith('packages/frontend/'),
  },
  {
    id: 'layer:integrations-and-nodes',
    name: 'Integrations and Nodes',
    description: 'Built-in integration nodes, credentials, LangChain nodes, and node extension packages.',
    match: (p) =>
      p.startsWith('packages/nodes-base/') ||
      p.startsWith('packages/@n8n/nodes-langchain/') ||
      p.startsWith('packages/extensions/'),
  },
  {
    id: 'layer:data-config-and-infra',
    name: 'Data Config and Infrastructure',
    description: 'Database entities and migrations, runtime configuration, Docker assets, CI, and deployment metadata.',
    match: (p) =>
      p.startsWith('packages/@n8n/db/') ||
      p.startsWith('packages/@n8n/config/') ||
      p.startsWith('docker/') ||
      p.startsWith('.github/') ||
      p.startsWith('.devcontainer/') ||
      p === 'cubic.yaml' ||
      p === 'turbo.json',
  },
  {
    id: 'layer:testing-and-evaluation',
    name: 'Testing and Evaluation',
    description: 'Automated tests, Playwright fixtures, AI evaluation harnesses, mocks, and test utilities.',
    match: (p) =>
      p.startsWith('packages/testing/') ||
      p.includes('/test/') ||
      p.includes('/tests/') ||
      p.includes('/__tests__/') ||
      p.endsWith('.test.ts') ||
      p.endsWith('.test.tsx') ||
      p.endsWith('.spec.ts') ||
      p.endsWith('.spec.tsx') ||
      p.endsWith('.snap'),
  },
  {
    id: 'layer:developer-tooling',
    name: 'Developer Tooling',
    description: 'Repository scripts, package tooling, linting, formatting, build orchestration, and contributor setup.',
    match: (p) =>
      p.startsWith('scripts/') ||
      p.startsWith('packages/node-dev/') ||
      p === 'package.json' ||
      p === 'pnpm-workspace.yaml' ||
      p === 'tsconfig.json' ||
      p === 'biome.jsonc' ||
      p === 'jest.config.js' ||
      p === 'vitest.workspace.ts' ||
      p === 'lefthook.yml',
  },
  {
    id: 'layer:docs-and-governance',
    name: 'Docs and Governance',
    description: 'Top-level documentation, licensing, security, contribution, and repository governance files.',
    match: (p, file) => file.fileCategory === 'docs' || /^[A-Z_]+.*\.md$/.test(p),
  },
  {
    id: 'layer:shared-packages',
    name: 'Shared Packages',
    description: 'Shared n8n packages that support multiple product areas but do not belong to a narrower layer.',
    match: (p) => p.startsWith('packages/@n8n/') || p.startsWith('packages/'),
  },
  {
    id: 'layer:repository-root',
    name: 'Repository Root',
    description: 'Remaining root-level assets and miscellaneous repository metadata.',
    match: () => true,
  },
];

const layerFor = (file) => layerRules.find((rule) => rule.match(file.path, file)) || layerRules[layerRules.length - 1];

const layers = layerRules.map((rule) => ({
  id: rule.id,
  name: rule.name,
  description: rule.description,
  nodeIds: [],
}));
const layerById = new Map(layers.map((layer) => [layer.id, layer]));

const moduleNodes = layers.map((layer) => ({
  id: `module:${layer.id.slice('layer:'.length)}`,
  type: 'module',
  name: layer.name,
  filePath: '',
  summary: layer.description,
  tags: ['layer', 'module'],
  complexity: 'moderate',
}));

const nodes = [...moduleNodes];
const edges = [];
const seenEdges = new Set();

const addEdge = (source, target, type, weight = 0.5) => {
  if (!source || !target || source === target) return;
  const key = `${source}\u0000${target}\u0000${type}`;
  if (seenEdges.has(key)) return;
  seenEdges.add(key);
  edges.push({ source, target, type, weight });
};

for (const file of files) {
  const nodeType = nodeTypeFor(file);
  const id = idFor(file);
  const layer = layerFor(file);
  layerById.get(layer.id).nodeIds.push(id);
  const summary = `${file.fileCategory} file in the n8n monorepo (${file.language}, ${file.sizeLines} lines). Path: ${file.path}.`;
  const tags = [
    file.fileCategory || 'file',
    file.language || 'unknown',
    layer.id.slice('layer:'.length),
  ].filter(Boolean);

  nodes.push({
    id,
    type: nodeType,
    name: displayName(file.path),
    filePath: file.path,
    summary,
    tags,
    complexity:
      file.sizeLines > 500 ? 'complex' : file.sizeLines > 150 ? 'moderate' : 'simple',
    languageNotes: `Detected as ${file.language}.`,
  });

  addEdge(`module:${layer.id.slice('layer:'.length)}`, id, 'contains', 1.0);
}

for (const [sourcePath, targets] of Object.entries(scan.importMap || {})) {
  const sourceFile = fileByPath.get(sourcePath);
  if (!sourceFile) continue;
  const sourceId = idFor(sourceFile);
  for (const targetPath of targets || []) {
    const targetFile = fileByPath.get(targetPath);
    if (!targetFile) continue;
    addEdge(sourceId, idFor(targetFile), 'imports', 0.7);
  }
}

const tour = [
  {
    order: 1,
    title: 'Project Overview',
    description: 'Start with the README and root package manifest to understand n8n as a workflow automation monorepo.',
    nodeIds: ['document:README.md', 'config:package.json'].filter((id) => nodes.some((n) => n.id === id)),
  },
  {
    order: 2,
    title: 'Workflow Runtime',
    description: 'Inspect the runtime and workflow packages that define shared workflow execution behavior.',
    nodeIds: layerById.get('layer:workflow-runtime').nodeIds.slice(0, 12),
  },
  {
    order: 3,
    title: 'Backend and CLI',
    description: 'Follow the server and CLI packages that expose n8n runtime behavior to users and deployments.',
    nodeIds: layerById.get('layer:backend-and-cli').nodeIds.slice(0, 12),
  },
  {
    order: 4,
    title: 'Editor UI',
    description: 'Explore the Vue-based frontend packages that power the n8n editor and related UI surfaces.',
    nodeIds: layerById.get('layer:frontend-ui').nodeIds.slice(0, 12),
  },
  {
    order: 5,
    title: 'Integrations',
    description: 'Review the built-in node and credential packages that provide n8n integrations.',
    nodeIds: layerById.get('layer:integrations-and-nodes').nodeIds.slice(0, 12),
  },
  {
    order: 6,
    title: 'Data and Deployment',
    description: 'Look at database, config, Docker, and CI infrastructure that supports local and production operation.',
    nodeIds: layerById.get('layer:data-config-and-infra').nodeIds.slice(0, 12),
  },
].filter((step) => step.nodeIds.length > 0);

const graph = {
  version: '1.0.0',
  project: {
    name: scan.name || 'n8n-monorepo',
    languages: scan.languages || [],
    frameworks: scan.frameworks || [],
    description: scan.description || 'n8n source repository',
    analyzedAt: now,
    gitCommitHash: commitHash,
  },
  nodes,
  edges,
  layers: layers.filter((layer) => layer.nodeIds.length > 0),
  tour,
};

fs.writeFileSync(path.join(intermediateDir, 'assembled-graph.json'), JSON.stringify(graph, null, 2));
fs.writeFileSync(path.join(uaDir, 'knowledge-graph.json'), JSON.stringify(graph, null, 2));

const stats = {
  nodes: nodes.length,
  edges: edges.length,
  layers: graph.layers.length,
  tourSteps: tour.length,
  nodeTypes: nodes.reduce((acc, node) => {
    acc[node.type] = (acc[node.type] || 0) + 1;
    return acc;
  }, {}),
  edgeTypes: edges.reduce((acc, edge) => {
    acc[edge.type] = (acc[edge.type] || 0) + 1;
    return acc;
  }, {}),
};

fs.writeFileSync(path.join(intermediateDir, 'deterministic-graph-stats.json'), JSON.stringify(stats, null, 2));
console.log(JSON.stringify(stats, null, 2));
