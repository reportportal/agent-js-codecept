/**
 * Builds the item tree of a launch from the flat v1 item list and normalizes it
 * for comparison.
 *
 * Sibling order is not compared: ReportPortal assigns ids in arrival order and
 * steps often share a millisecond start time, so `toComparable` sorts children
 * by content on both sides.
 *
 * Earlier attempts of a retried test are not in the item list: they come in the
 * `retries` field of the last attempt, while their children are in the list.
 * They become the `retries` of the last attempt's node.
 */

function buildTree(items, logs = []) {
  const logsByItem = new Map();
  for (const log of logs) {
    if (!logsByItem.has(log.itemId)) logsByItem.set(log.itemId, []);
    logsByItem.get(log.itemId).push(log);
  }

  const nodes = new Map();
  const add = (item) => {
    const node = { item, logs: logsByItem.get(item.id) || [], children: [], retries: [] };
    nodes.set(item.id, node);
    return node;
  };
  for (const item of items) {
    const node = add(item);
    node.retries = (item.retries || []).map(add);
  }
  const retryIds = new Set(items.flatMap((item) => (item.retries || []).map(({ id }) => id)));

  const roots = [];
  for (const node of nodes.values()) {
    if (retryIds.has(node.item.id)) continue;
    const parent = node.item.parent && nodes.get(node.item.parent);
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

const sortAttributes = (attributes) =>
  [...attributes]
    .map(({ key, value }) => (key === undefined ? { value } : { key, value }))
    .sort((a, b) => `${a.key}:${a.value}`.localeCompare(`${b.key}:${b.value}`));

/**
 * Plain shape used in assertions:
 * `{ name, type, status, hasStats?, description?, attributes?, children?, retries? }`.
 * `hasStats` appears only when false (nested steps); empty fields are left out.
 */
function normalize(node) {
  const { item } = node;
  const out = { name: item.name, type: item.type, status: item.status };
  if (item.hasStats === false) out.hasStats = false;
  if (item.description) out.description = item.description;
  if (item.attributes && item.attributes.length) out.attributes = sortAttributes(item.attributes);
  if (node.children.length) out.children = node.children.map(normalize);
  if (node.retries.length) out.retries = node.retries.map(normalize);
  return out;
}

// Key order differs between normalized and hand-written nodes, so sort by sorted keys.
const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
};

const sortKey = (node) => JSON.stringify(canonical(node));

/**
 * Recursively sorts children (and attributes) so that sibling order is ignored.
 * Retries keep their order.
 */
function toComparable(node) {
  const out = { ...node };
  if (out.attributes) out.attributes = sortAttributes(out.attributes);
  if (out.children) {
    out.children = out.children
      .map(toComparable)
      .sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  }
  if (out.retries) out.retries = out.retries.map(toComparable);
  return out;
}

/** Depth-first list of all nodes, earlier attempts included (raw, with `item` and `logs`). */
function flatten(roots) {
  const out = [];
  const visit = (node) => {
    out.push(node);
    node.retries.forEach(visit);
    node.children.forEach(visit);
  };
  roots.forEach(visit);
  return out;
}

const findByName = (roots, name) => flatten(roots).filter((node) => node.item.name === name);

module.exports = { buildTree, normalize, toComparable, flatten, findByName };
