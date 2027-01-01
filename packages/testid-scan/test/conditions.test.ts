/**
 * Angular: two separate blocks are alternatives when their conditions clearly exclude each other.
 * The second half matters more than the first: when it is not certain, the elements stay duplicates.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanTemplate } from '../src/index.ts';

const OK = ['OK (name)', 'OK (name)'];
const DUPLICATE = ['Needs test ID', 'Needs test ID'];
const button = '<button (click)="x()">Save</button>';
const statuses = (template: string) => scanTemplate(template).filter((r) => r.label === 'Save').map((r) => r.status);
const blocks = (a: string, b: string) => statuses(`@if (${a}) { ${button} }\n@if (${b}) { ${button} }`);
const ngIfs = (a: string, b: string) => statuses([a, b].map((c) => `<button *ngIf="${c}" (click)="x()">Save</button>`).join('\n'));

test('conditions that exclude each other are alternatives', () => {
  for (const [a, b] of [
    ["state === 'a'", "state === 'b'"], ["state == 'a'", "state == 'b'"], ["'a' === state", 'state === "b"'],
    ['step === 1', 'step === 2'], ['open === true', 'open === false'],
    ['ok', '!ok'], ['canEdit()', '!canEdit()'], ['user.admin', '!user?.admin'], ['this.ok', '!ok'], ['!!ok', '!(ok)'],
    ["mode === 'a'", "mode !== 'a'"], ["mode === 'a'", "!(mode === 'a')"], ['x === null', 'x !== null'],
    ["ready && state === 'a'", "state === 'b' && (other || more)"],
  ]) {
    assert.deepEqual(blocks(a, b), OK, `@if ${a} / ${b}`);
    if (!`${a}${b}`.includes('"')) assert.deepEqual(ngIfs(a, b), OK, `*ngIf ${a} / ${b}`);
  }
});

test('conditions that may both be true are still duplicates', () => {
  for (const [a, b] of [
    ["state === 'a'", "state === 'a'"], ["state === 'a'", "other === 'b'"], ["state !== 'a'", "state !== 'b'"],
    ['ok', 'ok'], ['ok', '!other'], ['a.ok', '!b.ok'],
    ["state === 'a' || all", "state === 'b'"], ["state === 'a' && x || all", "state === 'b'"], ['!(a && b)', 'a'],
    ["!state === 'a'", "state === 'a'"], ['can(1)', '!can(2)'], ['can(row)', '!can(row)'],
    ['state === A', 'state === B'], ['state === Status.A', 'state === Status.B'],
    ['user$ | async', '!(user$ | async)'], ['n > 5', 'n < 3'], ['list[i]', '!list[j]'],
    ["v == '1'", "v == '1.0'"], ["v == '1'", 'v == 1'], ['n === 1', 'n === 1.0'], ['a ? b : c', '!a'],
  ]) {
    assert.deepEqual(blocks(a, b), DUPLICATE, `@if ${a} / ${b}`);
    assert.deepEqual(ngIfs(a, b), DUPLICATE, `*ngIf ${a} / ${b}`);
  }
});

test('the same name declared in two places is two values', () => {
  assert.deepEqual(statuses(`@if (a$ | async; as s) { @if (s === 'x') { ${button} } }\n@if (b$ | async; as s) { @if (s === 'y') { ${button} } }`), DUPLICATE);
  assert.deepEqual(statuses(`<div *ngIf="a$ | async as s"><p *ngIf="s">${button}</p></div><div *ngIf="b$ | async as s"><p *ngIf="!s">${button}</p></div>`), DUPLICATE);
  assert.deepEqual(statuses(`@if (ok) { ${button} }\n@if (b$ | async; as ok) { @if (!ok) { ${button} } }`), DUPLICATE);
  assert.deepEqual(statuses(`@if (a) { @let ok = a.ok; @if (ok) { ${button} } }\n@if (b) { @let ok = b.ok; @if (!ok) { ${button} } }`), DUPLICATE);
  const loops = `@for (r of rows; track r.id) { @if (r.ok) { ${button} } }\n@for (r of others; track r.id) { @if (!r.ok) { ${button} } }`;
  assert.deepEqual(statuses(loops), DUPLICATE);
  assert.deepEqual(statuses('<p *ngFor="let r of rows"><button *ngIf="r.ok" (click)="x()">Save</button></p><p *ngFor="let r of others"><button *ngIf="!r.ok" (click)="x()">Save</button></p>'), DUPLICATE);
});

test('one alias around both blocks is one value', () => {
  assert.deepEqual(statuses(`@if (state$ | async; as s) { @if (s === 'x') { ${button} } @if (s === 'y') { <p>${button}</p> } }`), OK);
});

test('@else and @else if are the opposite of the conditions before them', () => {
  assert.deepEqual(statuses(`@if (ok) { <p>x</p> } @else { ${button} }\n@if (ok) { ${button} }`), OK);
  assert.deepEqual(statuses(`@if (ok) { <p>x</p> } @else if (b) { ${button} }\n@if (ok) { ${button} }`), OK);
  assert.deepEqual(statuses(`@if (ok) { <p>x</p> } @else { ${button} }\n@if (!ok) { ${button} }`), DUPLICATE);
  assert.deepEqual(statuses(`@if (ok && b) { <p>x</p> } @else { ${button} }\n@if (ok) { ${button} }`), DUPLICATE);
});

test('an element outside the blocks is still a duplicate of each of them', () => {
  assert.deepEqual(statuses(`@if (ok) { ${button} }\n@if (!ok) { ${button} }\n${button}`), [...DUPLICATE, 'Needs test ID']);
});

test('a fixed test ID in two blocks that exclude each other is not a duplicate', () => {
  const rows = (b: string) => scanTemplate(`<button *ngIf="ok" data-testid="orders-save">A</button><button *ngIf="${b}" data-testid="orders-save">B</button>`).map((r) => r.status);
  assert.deepEqual(rows('!ok'), ['OK (test ID)', 'OK (test ID)']);
  assert.deepEqual(rows('other'), ['Fix test ID', 'Fix test ID']);
});
