import { z } from 'zod';
import { Change, Chat, Item, Project, Prompt, Repository, Turn } from '../src/protocol/index.ts';

type Schema = { [key: string]: unknown; $ref?: string; const?: unknown; enum?: unknown[]; anyOf?: Schema[]; oneOf?: Schema[]; allOf?: Schema[]; items?: Schema; properties?: Record<string, Schema>; additionalProperties?: Schema | boolean };

const constOf = (schema: Schema) => ['kind', 'type'].map((name) => schema.properties?.[name]?.const).find((value) => typeof value === 'string') as string | undefined;

/** By place in a stored record: the only words that it can hold, such as those of "Item(watch).why". */
export function storedValues(): Record<string, string> {
  const all = new Map<string, Set<string>>();
  for (const [name, record] of Object.entries({ Chat, Item, Turn, Project, Repository, Prompt, Change })) {
    const root = z.toJSONSchema(record, { io: 'input', unrepresentable: 'any' }) as Schema;
    const isOnce = (path: string) => !/^Change\(\w+\)\.(chat|turns?|items?|project|repository|prompts?)$/.test(path); // That is one of the others.
    const walk = (schema: Schema, path: string, within: string[]) => {
      if (schema.$ref) {
        if (within.includes(schema.$ref)) return;
        const found = schema.$ref.split('/').slice(1).reduce<Schema>((at, key) => at[key] as Schema, root);
        return walk(found, path, [...within, schema.$ref]);
      }
      for (const value of schema.enum ?? ('const' in schema ? [schema.const] : [])) all.set(path, (all.get(path) ?? new Set()).add(String(value)));
      for (const one of [...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...(schema.allOf ?? [])]) walk(one, constOf(one) ? `${path}(${constOf(one)})` : path, within);
      for (const [key, value] of Object.entries(schema.properties ?? {})) if (isOnce(`${path}.${key}`)) walk(value, `${path}.${key}`, within);
      if (schema.items) walk(schema.items, `${path}[]`, within);
      if (typeof schema.additionalProperties === 'object') walk(schema.additionalProperties, `${path}.*`, within);
    };
    walk(root, name, []);
  }
  return Object.fromEntries([...all].sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, values]) => [path, [...values].sort().join(' | ')]));
}
