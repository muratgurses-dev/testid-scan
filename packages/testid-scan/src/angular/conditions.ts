/**
 * Conditions that exclude each other: `@if (state === 'a')` next to `@if (state === 'b')`, or `*ngIf="x"` next to
 * `*ngIf="!x"`. They are separate blocks, not one if/else chain, but only one of them is on the page at a time.
 *
 * Each condition is reduced to facts written as a Branch: same group and another arm means "cannot both be true".
 * Only what is certain from the source becomes a fact. Anything else (a pipe, a call with arguments, `||`, a
 * comparison with a variable or an enum member) gives none, so the elements still count as duplicates.
 */
import type { Branch } from '../types.ts';
import { IDENT } from '../html/template.ts';
import type { Template } from '../html/template.ts';

/** A name declared in part of the template (`let row`, `as user`): the same name elsewhere is another value. */
interface Declaration { name: string; start: number; end: number }

const PATH = `${IDENT}(?:\\(\\))?(?:[?!]?\\.${IDENT}(?:\\(\\))?)*`;
const LITERAL = `'[^'\\\\]*'|"[^"\\\\]*"|-?\\d+(?:\\.\\d+)?|true|false|null|undefined`;
const TRUTHY = new RegExp(`^${PATH}$`);
const COMPARED = new RegExp(`^(${PATH})\\s*([=!]==?)\\s*(${LITERAL})$`);
const COMPARED_REVERSED = new RegExp(`^(${LITERAL})\\s*([=!]==?)\\s*(${PATH})$`);
const KEYWORDS = new Set(['true', 'false', 'null', 'undefined']);

/** Split at top-level `&&`. Undefined when a top-level `||`, `?:`, `;`, `,` or pipe makes the parts uncertain, or nothing closes. */
function conjuncts(expr: string): string[] | undefined {
  const parts: string[] = [];
  let depth = 0; let from = 0;
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (ch === '\'' || ch === '"' || ch === '`') {
      const close = expr.indexOf(ch, i + 1);
      if (close < 0) return undefined;
      i = close;
    } else if ('([{'.includes(ch)) depth += 1;
    else if (')]}'.includes(ch)) { depth -= 1; if (depth < 0) return undefined; }
    else if (depth === 0) {
      if (ch === '|' || ch === ';' || ch === ',' || (ch === '?' && expr[i + 1] !== '.')) return undefined;
      if (ch === '&' && expr[i + 1] === '&') { parts.push(expr.slice(from, i)); from = i + 2; i += 1; }
    }
  }
  return depth === 0 ? [...parts, expr.slice(from)].map((p) => p.trim()) : undefined;
}

/** What is inside the parentheses when one pair encloses the whole expression. */
function unwrapped(expr: string): string | undefined {
  if (!expr.startsWith('(') || !expr.endsWith(')')) return undefined;
  const inner = expr.slice(1, -1);
  let depth = 0;
  for (const ch of inner) { if (ch === '(') depth += 1; else if (ch === ')') { depth -= 1; if (depth < 0) return undefined; } }
  return inner.trim();
}

/** Facts that hold while `expr` is true (or, negated, while it is false). `scopeOf` tells same-named values apart. */
function factsOf(expr: string, negated: boolean, scopeOf: (root: string) => string | undefined): Branch[] {
  const text = expr.trim();
  const parts = conjuncts(text);
  if (!parts) return [];
  // "not (a and b)" does not say which of them is false
  if (parts.length > 1) return negated ? [] : parts.flatMap((p) => factsOf(p, false, scopeOf));
  const inner = unwrapped(text);
  if (inner !== undefined) return factsOf(inner, negated, scopeOf);

  const subjectOf = (path: string): string | undefined => {
    const full = path.replace(/[?!]\./g, '.');
    const clean = full.replace(/^this\./, '');
    const root = /^[\w$]+/.exec(clean)?.[0] ?? '';
    const scope = KEYWORDS.has(root) || root.startsWith('$') ? undefined : clean !== full ? '' : scopeOf(root);
    return scope === undefined ? undefined : `${scope}:${clean}`;
  };

  const compared = COMPARED.exec(text);
  const reversed = compared ? undefined : COMPARED_REVERSED.exec(text);
  if (compared || reversed) {
    const [path, operator, literal] = compared ? [compared[1], compared[2], compared[3]] : [reversed![3], reversed![2], reversed![1]];
    const subject = subjectOf(path);
    if (!subject) return [];
    const loose = operator.length === 2;
    const quoted = /^['"]/.test(literal);
    const value = quoted ? `'${literal.slice(1, -1)}'` : /^-?\d/.test(literal) ? String(Number(literal)) : literal;
    const equal = operator.startsWith('=') !== negated;
    const facts: Branch[] = [{ group: `cond:${loose ? '==' : '==='}:${value}:${subject}`, arm: equal ? 1 : 0 }];
    // x === 'a' and x === 'b': never both. Values of one type only; with ==, '1' and '1.0' can both equal the number 1.
    const type = quoted ? 'string' : /^-?\d/.test(literal) ? 'number' : literal === 'true' || literal === 'false' ? 'boolean' : undefined;
    if (equal && type && !(loose && quoted && !Number.isNaN(Number(literal.slice(1, -1))))) facts.push({ group: `cond:value:${type}:${subject}`, arm: value });
    return facts;
  }
  if (text.startsWith('!')) {
    // `!` binds to what follows it directly: `!x === 'a'` compares !x, it does not negate the comparison
    const operand = text.slice(1).trim();
    return operand.startsWith('!') || unwrapped(operand) !== undefined || TRUTHY.test(operand) ? factsOf(operand, !negated, scopeOf) : [];
  }
  if (!TRUTHY.test(text)) return [];
  const subject = subjectOf(text);
  return subject ? [{ group: `cond:truthy:${subject}`, arm: negated ? 0 : 1 }] : [];
}

/** The expression of an @if header or an *ngIf value, without `; as x`, `as x` and `; else other`. */
const expressionOf = (header: string): string => header.split(';')[0].replace(new RegExp(`\\s+as\\s+${IDENT}\\s*$`), '');

/** For every node, the facts given by the @if blocks around it and by its own *ngIf (not those of its ancestors). */
export function conditionBranches(tpl: Template): Branch[][] {
  const declared: Declaration[] = [];
  const unscoped = new Set<string>(); // template references and @let: visible in their view only, which is not tracked here
  for (const m of tpl.src.matchAll(new RegExp(`@let\\s+(${IDENT})`, 'g'))) unscoped.add(m[1].toLowerCase());
  const declare = (header: string, start: number, end: number) => {
    for (const m of header.matchAll(new RegExp(`\\b(?:let|as)\\s+(${IDENT})`, 'g'))) declared.push({ name: m[1].toLowerCase(), start, end });
  };
  for (const arm of tpl.ifArms) declare(arm.condition ?? '', arm.open, arm.end);
  for (const block of tpl.forBlocks) {
    for (const name of [...block.loop.itemVars, ...block.loop.indexVars]) declared.push({ name: name.toLowerCase(), start: block.open, end: block.end });
    declare(block.header.replace(/,/g, ', let '), block.open, block.end);
  }
  for (const node of tpl.nodes) {
    for (const [name, value] of node.attrs) {
      if (name.startsWith('*')) declare(value, node.start, node.contentEnd);
      else if (name.startsWith('let-')) declared.push({ name: name.slice(4), start: node.start, end: node.contentEnd });
      else if (/^(?:#|ref-)/.test(name)) unscoped.add(name.replace(/^(?:#|ref-)/, ''));
    }
  }
  /** Which value a name stands for at `at`: the component's own, or the innermost declaration around it. */
  const scopeAt = (at: number) => (root: string): string | undefined => {
    const name = root.toLowerCase(); // attribute names are read in lowercase
    if (unscoped.has(name)) return undefined;
    const around = declared.filter((d) => d.name === name && at > d.start && at < d.end).sort((a, b) => b.start - a.start)[0];
    return around ? String(around.start) : '';
  };

  const arms = tpl.ifArms.map((arm) => ({
    ...arm,
    facts: [
      ...(arm.condition === undefined ? [] : factsOf(expressionOf(arm.condition), false, scopeAt(arm.at))),
      // an @else arm is reached only when every condition before it was false
      ...arm.earlier.flatMap((condition) => factsOf(expressionOf(condition), true, scopeAt(arm.at))),
    ],
  }));
  return tpl.nodes.map((node) => {
    const ngIf = node.attrs.get('*ngif');
    return [
      ...arms.filter((arm) => node.start > arm.open && node.start < arm.end).flatMap((arm) => arm.facts),
      ...(ngIf === undefined ? [] : factsOf(expressionOf(ngIf), false, scopeAt(node.start))),
    ];
  });
}
