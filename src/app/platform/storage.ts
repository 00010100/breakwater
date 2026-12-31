import type { Store } from "../store";

/**
 * Хранилище браузера. Если оно недоступно, запись живёт до перезагрузки.
 * tab — помнит только эта вкладка, пока её не закроют.
 */
export function browserStore(tab = false): Store {
  const storage = () => (tab ? sessionStorage : localStorage);
  const memory = new Map<string, string>();
  return {
    read(key) {
      try {
        return storage().getItem(key) ?? memory.get(key) ?? null;
      } catch {
        return memory.get(key) ?? null;
      }
    },
    write(key, value) {
      try {
        storage().setItem(key, value);
        memory.delete(key);
      } catch {
        // Приватный режим, запрет или переполнение: помним до перезагрузки.
        memory.set(key, value);
      }
    },
    remove(key) {
      memory.delete(key);
      try {
        storage().removeItem(key);
      } catch {
        // Нечего убирать.
      }
    },
  };
}
