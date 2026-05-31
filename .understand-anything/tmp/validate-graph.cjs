#!/usr/bin/env node
const fs = require('fs');

const graphPath = process.argv[2];
const outputPath = process.argv[3];
const graph = JSON.parse(fs.readFileSync(graphPath, 'utf8'));
const issues = [];
const warnings = [];

if (!Array.isArray(graph.nodes)) issues.push('graph.nodes is not an array');
if (!Array.isArray(graph.edges)) issues.push('graph.edges is not an array');
if (!Array.isArray(graph.layers)) issues.push('graph.layers is not an array');
if (!Array.isArray(graph.tour)) issues.push('graph.tour is not an array');

const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
const edges = Array.isArray(graph.edges) ? graph.edges : [];
const layers = Array.isArray(graph.layers) ? graph.layers : [];
const tour = Array.isArray(graph.tour) ? graph.tour : [];

const nodeIds = new Set();
const duplicateIds = new Set();
for (const node of nodes) {
  if (!node.id) issues.push('node missing id');
  if (!node.type) issues.push(`node ${node.id || '<missing>'} missing type`);
  if (!node.name) issues.push(`node ${node.id || '<missing>'} missing name`);
  if (!node.summary) issues.push(`node ${node.id || '<missing>'} missing summary`);
  if (!Array.isArray(node.tags) || node.tags.length === 0) {
    issues.push(`node ${node.id || '<missing>'} missing tags`);
  }
  if (nodeIds.has(node.id)) duplicateIds.add(node.id);
  nodeIds.add(node.id);
}
for (const id of duplicateIds) issues.push(`duplicate node id ${id}`);

for (const [index, edge] of edges.entries()) {
  if (!nodeIds.has(edge.source)) issues.push(`edge[${index}] source missing: ${edge.source}`);
  if (!nodeIds.has(edge.target)) issues.push(`edge[${index}] target missing: ${edge.target}`);
  if (!edge.type) issues.push(`edge[${index}] missing type`);
}

const assigned = new Map();
for (const layer of layers) {
  for (const field of ['id', 'name', 'description']) {
    if (!layer[field]) issues.push(`layer missing ${field}`);
  }
  if (!Array.isArray(layer.nodeIds)) {
    issues.push(`layer ${layer.id || '<missing>'} nodeIds is not an array`);
    continue;
  }
  for (const id of layer.nodeIds) {
    if (!nodeIds.has(id)) issues.push(`layer ${layer.id} refs missing node ${id}`);
    if (assigned.has(id)) warnings.push(`node ${id} appears in multiple layers`);
    assigned.set(id, layer.id);
  }
}

const fileLevelTypes = new Set(['file', 'config', 'document', 'service', 'pipeline', 'table', 'schema', 'resource', 'endpoint']);
for (const node of nodes) {
  if (fileLevelTypes.has(node.type) && !assigned.has(node.id)) {
    issues.push(`file-level node not assigned to a layer: ${node.id}`);
  }
}

for (const [index, step] of tour.entries()) {
  for (const field of ['order', 'title', 'description']) {
    if (step[field] === undefined || step[field] === '') issues.push(`tour[${index}] missing ${field}`);
  }
  if (!Array.isArray(step.nodeIds)) {
    issues.push(`tour[${index}] nodeIds is not an array`);
    continue;
  }
  for (const id of step.nodeIds) {
    if (!nodeIds.has(id)) issues.push(`tour[${index}] refs missing node ${id}`);
  }
}

const connected = new Set();
for (const edge of edges) {
  connected.add(edge.source);
  connected.add(edge.target);
}
const orphanCount = nodes.filter((node) => !connected.has(node.id)).length;
if (orphanCount) warnings.push(`${orphanCount} nodes have no edges`);

const stats = {
  totalNodes: nodes.length,
  totalEdges: edges.length,
  totalLayers: layers.length,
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

fs.writeFileSync(outputPath, JSON.stringify({ issues, warnings, stats }, null, 2));
console.log(JSON.stringify({ issueCount: issues.length, warningCount: warnings.length, stats }, null, 2));
process.exit(issues.length ? 1 : 0);
