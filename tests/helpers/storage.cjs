function createMemoryStorage(initial = {}) {
  const values = new Map(Object.entries(structuredClone(initial)));
  return {
    get(key) {
      return values.has(key) ? structuredClone(values.get(key)) : undefined;
    },
    set(key, value) {
      values.set(key, structuredClone(value));
    },
    remove(key) {
      values.delete(key);
    },
    keys() {
      return [...values.keys()];
    },
    info() {
      return { currentSize: Math.ceil(JSON.stringify([...values]).length / 1024), limitSize: 10240 };
    }
  };
}

module.exports = { createMemoryStorage };
