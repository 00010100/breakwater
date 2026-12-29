import type { Store } from "../store";

/** Хранилище браузера. Если оно недоступно, запись живёт до перезагрузки. */
export function browserStore(): Store {
  const memory = new Map<string, string>();
  return {
    read(key) {
      try {
        return localStorage.getItem(key) ?? memory.get(key) ?? null;
      } catch {
        return memory.get(key) ?? null;
      }
    },
    write(key, value) {
      try {
        localStorage.setItem(key, value);
        memory.delete(key);
      } catch {
        // Приватный режим, запрет или переполнение: помним до перезагрузки.
        memory.set(key, value);
      }
    },
    remove(key) {
      memory.delete(key);
      try {
        localStorage.removeItem(key);
      } catch {
        // Нечего убирать.
      }
    },
  };
}
