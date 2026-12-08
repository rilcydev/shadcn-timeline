/**
 * This oracle owns `cn`'s promise for class lists, checked on the string that
 * `cn(...args)` returns and on what a second `cn` call returns for that string.
 * It owns `src/lib/utils.ts#cn`.
 *
 * ```ts
 * cn('pb-8', 'pb-2') // → 'pb-2'
 * cn('group relative pb-8 pl-8 sm:pl-44', 'pl-4') // → 'group relative pb-8 sm:pl-44 pl-4'
 * cn('text-xl font-bold text-primary', 'text-sm') // → 'font-bold text-primary text-sm'
 * cn('pb-8', false, null, undefined, 0, '') // → 'pb-8'
 * cn(['text-xl', 'text-sm']) // → 'text-sm'
 * cn({ 'pb-8': true, 'pl-4': true, 'pb-2': false }) // → 'pb-8 pl-4'
 * cn(cn('pb-8', 'pb-2')) // → 'pb-2'
 * ```
 *
 * `cp('pb-8', 'p-2')` is the case that is easy to get wrong from the other
 * direction: the later `p-2` also sets the bottom padding, so it takes the
 * earlier `pb-8` with it, while the reverse order keeps both — `pl-8` narrows
 * one side of a padding that `p-2` has already set, and narrowing does not
 * erase the shorthand it refines.
 *
 * Three moving parts decide the result. The **class list** is the arguments in
 * the order the caller wrote them, each string argument split on whitespace, so
 * a default string may hold several classes (`'group relative pb-8 pl-8
 * sm:pl-44'`), an array contributes its items in the order it holds them, and
 * an object contributes the keys whose value is truthy, in key order. The
 * **property family** is the Tailwind property a class sets, with the padding
 * shorthands forming a hierarchy (`p` covers `py` and `px`, `py` covers `pt`
 * and `pb`, `px` covers `pl` and `pr`). The **variant prefix** is everything
 * before the last colon (`sm:`, `hover:`): the same property under another
 * prefix is another declaration.
 *
 * For every list of class-value arguments, `cn` returns the normalised class
 * list in which each property keeps only its last-written value under its own
 * variant prefix — a later argument overrides the default it conflicts with —
 * while other properties, other prefixes, and class names it does not
 * recognise (`group`, `relative`, and anything outside Tailwind) all survive
 * in their original order; an argument that is `false`, `null`, `undefined`,
 * `0`, or blank contributes no class; the returned string is single-spaced
 * with no empty token; and passing it back to `cn` returns it unchanged.
 *
 * The model reads only the argument list: it flattens every argument the way
 * a class list is defined to flatten, classifies every token by prefix and
 * family, drops a token when a later token under the same prefix covers its
 * family, and joins what is left. The grammar draws arguments from a
 * vocabulary of real classes used by the components, plus the falsy
 * arguments, blank strings, multi-class strings, one nested array and one
 * object; every generated history is therefore one the caller could have
 * written. The driver records the returned string, the second call's string,
 * and any thrown error; the check compares all three. Constructed histories
 * pin one conflict under two variant prefixes and one conflict across
 * families, and the calibrations plant an unmerged list, a stale duplicate, a
 * changed re-merge, and a thrown error that the law must each reject.
 *
 * Limits: numbers and bigints are valid `ClassValue` items and are not
 * generated, so their stringification is outside the claim; the family table
 * covers only the vocabulary below, and a class outside it is expected to
 * survive untouched rather than to be classified; a project Tailwind config or
 * plugin that redefines these families is outside the claim.
 */
import fc from 'fast-check';
import type { ClassValue } from 'clsx';
import { differs, oracleProperty, pass, type Verdict } from '@tanstack/oracles';

import { cn } from '../src/lib/utils';

/** One argument of a `cn` call; `#…` slots are decoded to non-string values. */
type History = ReadonlyArray<string>;

const LAW =
  'cn returns the fused class list: last value per property, per variant';

const FALSY_SLOTS: ReadonlyArray<string> = [
  '#false',
  '#null',
  '#undefined',
  '#zero',
];

/** Real classes the components pass, the falsy arguments, and blank strings. */
const SLOTS: ReadonlyArray<string> = [
  // falsy and blank arguments
  '#false',
  '#null',
  '#undefined',
  '#zero',
  '',
  '   ',
  // padding, including the shorthand hierarchy used by the timeline
  'p-2',
  'pt-2',
  'pr-2',
  'pb-8',
  'pb-2',
  'pl-8',
  'pl-4',
  'py-2',
  'px-4',
  'sm:pl-44',
  'sm:pl-4',
  'sm:pb-8',
  // typography: size, colour and weight are separate families
  'text-xs',
  'text-sm',
  'text-xl',
  'text-primary',
  'text-muted-foreground',
  'text-destructive-foreground',
  'font-bold',
  'font-semibold',
  // layout, border, radius, size, margin
  'block',
  'flex',
  'inline-flex',
  'hidden',
  'border',
  'border-2',
  'border-4',
  'relative',
  'absolute',
  'rounded-md',
  'rounded-full',
  'rounded-none',
  'w-36',
  'w-full',
  'w-2',
  'mb-0',
  'mb-3',
  // class names Tailwind does not define: they must survive untouched
  'group',
  'group-last',
  'whatever',
  // composite ClassValue arguments: an array and an object
  '#array',
  '#array-nested',
  '#object',
  // several classes in one argument, as the component defaults are written
  'group relative pb-8 pl-8 sm:pl-44',
  'text-xl font-bold text-primary',
  'pb-8 pl-4',
  ' pb-8 ',
  'pb-8\tpl-8',
];

const PAD_AXIS = new Map([
  ['px', 'x'],
  ['py', 'y'],
  ['pt', 'top'],
  ['pr', 'right'],
  ['pb', 'bottom'],
  ['pl', 'left'],
]);

/** A later padding shorthand covers the narrower axes it sets. */
const PAD_COVERS = new Map<string, ReadonlyArray<string>>([
  ['all', ['all', 'x', 'y', 'top', 'right', 'bottom', 'left']],
  ['x', ['x', 'left', 'right']],
  ['y', ['y', 'top', 'bottom']],
]);

const FONT_SIZES = new Set(['xs', 'sm', 'base', 'lg', 'xl', '2xl']);

/**
 * The composite `ClassValue` slots: the argument the driver passes, and the
 * classes it contributes (an array's items in order, an object's truthy keys in
 * key order), which is what a class list means.
 */
const COMPOSITES: ReadonlyArray<{
  slot: string;
  value: ClassValue;
  tokens: ReadonlyArray<string>;
}> = [
  { slot: '#array', value: ['pb-8', 'pb-2'], tokens: ['pb-8', 'pb-2'] },
  {
    slot: '#array-nested',
    value: ['pb-8', ['pl-8']],
    tokens: ['pb-8', 'pl-8'],
  },
  {
    slot: '#object',
    value: { 'pb-8': true, 'pl-4': true, 'pb-2': false },
    tokens: ['pb-8', 'pl-4'],
  },
];

/** The Tailwind property a class sets, or `null` when it sets none this oracle reads. */
function family(base: string): string | null {
  const pad = /^(p|px|py|pt|pr|pb|pl)-(.+)$/.exec(base);
  if (pad) return `pad:${pad[1] === 'p' ? 'all' : PAD_AXIS.get(pad[1]!)}`;
  const text = /^text-(.+)$/.exec(base);
  if (text) return FONT_SIZES.has(text[1]!) ? 'font-size' : 'colour';
  if (/^font-(bold|semibold|medium|normal)$/.test(base)) return 'font-weight';
  if (
    ['block', 'inline-flex', 'flex', 'hidden', 'grid', 'inline'].includes(base)
  )
    return 'display';
  if (/^border(-\d+)?$/.test(base)) return 'border-width';
  if (['relative', 'absolute', 'static', 'fixed'].includes(base))
    return 'position';
  if (/^rounded(-(none|sm|md|lg|full))?$/.test(base)) return 'radius';
  if (/^w-/.test(base)) return 'width';
  if (/^h-/.test(base)) return 'height';
  if (/^mb-/.test(base)) return 'margin-bottom';
  return null;
}

function covers(later: string, earlier: string): boolean {
  if (later === earlier) return true;
  if (!later.startsWith('pad:') || !earlier.startsWith('pad:')) return false;
  return PAD_COVERS.get(later.slice(4))?.includes(earlier.slice(4)) ?? false;
}

/** The classes one argument contributes: a falsy slot contributes none. */
function tokensOf(slot: string): ReadonlyArray<string> {
  if (FALSY_SLOTS.includes(slot)) return [];
  const composite = COMPOSITES.find((entry) => entry.slot === slot);
  if (composite) return composite.tokens;
  return slot.split(/\s+/).filter((token) => token.length > 0);
}

/** Fuse a token list: keep the last value of each (prefix, family), in order. */
function fuse(tokens: ReadonlyArray<string>): string {
  const parsed = tokens.map((token) => {
    const cut = token.lastIndexOf(':');
    return {
      token,
      prefix: cut >= 0 ? token.slice(0, cut) : '',
      family: family(cut >= 0 ? token.slice(cut + 1) : token),
    };
  });
  const kept: Array<string> = [];
  for (let index = 0; index < parsed.length; index += 1) {
    const current = parsed[index]!;
    const overridden = parsed.slice(index + 1).some((later) => {
      if (later.prefix !== current.prefix) return false;
      if (later.family === null || current.family === null) return false;
      return covers(later.family, current.family);
    });
    if (!overridden) kept.push(current.token);
  }
  return kept.join(' ');
}

/** Every class the arguments name, in order, with nothing fused away. */
function unfused(history: History): string {
  return history.flatMap((slot) => tokensOf(slot)).join(' ');
}

function classesOf(history: History): ClassValue[] {
  return history.map((slot) => {
    switch (slot) {
      case '#false':
        return false;
      case '#null':
        return null;
      case '#undefined':
        return undefined;
      case '#zero':
        return 0;
      default:
        return COMPOSITES.find((entry) => entry.slot === slot)?.value ?? slot;
    }
  });
}

type Expected = { result: string; idempotent: string };

const arbitrary = fc.array(fc.constantFrom(...SLOTS), { maxLength: 6 });

const law = {
  statement:
    'For every list of class-value arguments, cn returns the normalised class list in which each Tailwind property keeps only its last-written value under its own variant prefix, other properties, other prefixes and unrecognised class names survive in order, an array contributes its items in order and an object its truthy keys in key order, a false, null, undefined, 0 or blank argument contributes no class, and re-merging the result returns it unchanged.',
  authority:
    "src/components/timeline.tsx:19 — className={cn('group relative pb-8 pl-8 sm:pl-44', className)}: the caller's className must override the default it conflicts with while sm:pl-44 stays; src/components/ui/badge.tsx:36 — className={cn(badgeVariants({ variant }), className)}; src/lib/utils.ts:4-5 — cn(...inputs: ClassValue[]) { return twMerge(clsx(inputs)) }, whose parameter type admits strings, arrays, objects and falsy values.",
  limits:
    'Numbers and bigints are valid ClassValue items and are not generated, so their stringification is outside the claim. The family table classifies only the vocabulary in SLOTS; a class outside it is expected to survive untouched. A Tailwind config or plugin that redefines these families is outside the claim.',
};

oracleProperty<History, Expected>({
  id: 'cn-fused-class-list',
  law,
  owns: ['src/lib/utils.ts#cn'],
  histories: {
    arbitrary,
    runs: 100,
    fixedSeeds: [42, 7],
    constructed: [
      {
        // The component default from timeline.tsx:19 with a caller override:
        // `pl-4` fuses with the default `pl-8`, and `sm:pl-44` is untouched
        // because it carries another prefix.
        name: 'default-overridden',
        enters: [],
        build: (): History => ['group relative pb-8 pl-8 sm:pl-44', 'pl-4'],
      },
      {
        // A conflict inside one multi-class string, beside two families that
        // must not touch: size fuses, colour and weight stay.
        name: 'family-split',
        enters: [],
        build: (): History => ['text-xl font-bold text-primary', 'text-sm'],
      },
      {
        // The shorthand hierarchy both ways: later `p-2` erases the earlier
        // `pb-8`, while earlier `p-2` survives a later `pb-8`.
        name: 'shorthand-hierarchy',
        enters: [],
        build: (): History => ['pb-8', 'p-2', 'pt-2'],
      },
    ],
    fixed: [
      {
        name: 'falsy-only',
        history: ['#false', '#null', '#undefined', '#zero', '', '   '],
      },
    ],
  },
  model: (history): Expected => {
    const result = fuse(history.flatMap((slot) => tokensOf(slot)));
    return { result, idempotent: fuse(tokensOf(result)) };
  },
  driver: (history, observe) => {
    let result: string | undefined;
    let error: string | null = null;
    try {
      result = cn(...classesOf(history));
    } catch (thrown) {
      error = String((thrown as Error)?.message ?? thrown);
    }
    observe('error', error);
    if (result === undefined) return;
    observe('result', result);
    try {
      observe('idempotent', cn(result));
    } catch (thrown) {
      observe(
        'idempotent',
        `threw: ${String((thrown as Error)?.message ?? thrown)}`
      );
    }
  },
  check: (_history, observations, expected): Verdict => {
    const at = (checkpoint: string): unknown => {
      const found = observations.find(
        (observation) => observation.checkpoint === checkpoint
      );
      return found === undefined
        ? `<no ${checkpoint} observation>`
        : found.value;
    };
    return (
      differs('error', `${LAW}: never throws`, at('error'), null) ??
      differs('result', LAW, at('result'), expected.result) ??
      differs(
        'idempotent',
        `${LAW}: re-merging changes nothing`,
        at('idempotent'),
        expected.idempotent
      ) ??
      pass
    );
  },
  calibrations: [
    {
      name: 'unfused list: the caller override never wins',
      law: LAW,
      history: { constructed: 'default-overridden' },
      corrupt: (trace) =>
        trace.map((observation) =>
          observation.checkpoint === 'result'
            ? {
                ...observation,
                value: unfused(['group relative pb-8 pl-8 sm:pl-44', 'pl-4']),
              }
            : observation
        ),
    },
    {
      name: 'stale value kept beside its replacement',
      law: LAW,
      history: { constructed: 'family-split' },
      corrupt: (trace) =>
        trace.map((observation) =>
          observation.checkpoint === 'result'
            ? { ...observation, value: `${String(observation.value)} text-xl` }
            : observation
        ),
    },
    {
      name: 're-merge drifts',
      law: `${LAW}: re-merging changes nothing`,
      history: { constructed: 'shorthand-hierarchy' },
      corrupt: (trace) =>
        trace.map((observation) =>
          observation.checkpoint === 'idempotent'
            ? { ...observation, value: `${String(observation.value)} pb-8` }
            : observation
        ),
    },
    {
      name: 'a throw instead of a class list',
      law: `${LAW}: never throws`,
      history: { constructed: 'family-split' },
      corrupt: (trace) =>
        trace.map((observation) =>
          observation.checkpoint === 'error'
            ? { ...observation, value: 'TypeError: cn is not a function' }
            : observation
        ),
    },
  ],
});
