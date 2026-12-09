const { kvs, WhereConditions } = require("@forge/kvs");

async function read(key, fallback) {
  const value = await kvs.get(key);
  return value === undefined || value === null ? fallback : value;
}

async function write(key, value, options) {
  await kvs.set(key, value, options);
}

async function remove(key) {
  await kvs.delete(key);
}

// The time part counts down, so a key-prefix query returns the newest items first.
const ID_EPOCH_MAX = 8.64e15;

function newId(prefix) {
  const time = (ID_EPOCH_MAX - Date.now()).toString(36).padStart(11, "0");
  const random = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${time}-${random}`;
}

function itemKey(collection, scope, id) {
  return `${collection}:${scope || "site"}:${id}`;
}

async function putItem(collection, scope, item, options) {
  if (!item.id) throw new Error(`Missing id for ${collection}.`);
  await kvs.set(itemKey(collection, scope, item.id), item, options);
  return item;
}

async function getItem(collection, scope, id) {
  if (!id) return null;
  return read(itemKey(collection, scope, id), null);
}

async function deleteItem(collection, scope, id) {
  await kvs.delete(itemKey(collection, scope, id));
}

async function listItems(collection, scope, { max = 500 } = {}) {
