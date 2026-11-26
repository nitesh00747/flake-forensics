/**
 * Generates a TestCafe + Cucumber demo (a fictional web shop): 10 nightly Cucumber JSON reports,
 * with one flaky scenario per root cause and one broken scenario.
 *
 *   npx tsx scripts/make-demo-cucumber.ts
 *   npx tsx src/cli.ts analyze demo/cucumber/results --repo demo/cucumber/sample-repo
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(process.cwd(), 'demo', 'cucumber');
const OUT = join(ROOT, 'results');
const STEPS_FILE = 'features/step_definitions/checkout.steps.js';
const stepSource = readFileSync(join(ROOT, 'sample-repo', STEPS_FILE), 'utf8').split('\n');
const RUNS = 10;

/** Line of the step definition whose pattern starts with `text`, as cucumber-js reports it */
function loc(pattern: string): string {
  const i = stepSource.findIndex((l) => l.includes(`'${pattern}`));
  if (i < 0) throw new Error(`step not found: ${pattern}`);
  return `${STEPS_FILE}:${i + 1}`;
}

interface StepSpec {
  kw: string;
  name: string;
  def: string;
  ms: number;
}
interface Failure {
  step: number;
  error: string;
  output?: string[];
  ms?: number;
}
interface ScenarioSpec {
  name: string;
  line: number;
  steps: StepSpec[];
  failIn?: (run: number) => Failure | undefined;
  passOutput?: Record<number, string[]>;
}

const login: StepSpec = { kw: 'Given ', name: 'I am logged in as a customer', def: 'I am logged in as a customer', ms: 2100 };
const s = (kw: string, name: string, def: string, ms: number): StepSpec => ({ kw, name, def, ms });

const SCENARIOS: ScenarioSpec[] = [
  {
    name: 'Place an order',
    line: 6,
    steps: [
      login,
      s('When ', 'I enter shipping zip "33101"', 'I enter shipping zip', 1800),
      s('And ', 'I submit the order', 'I submit the order', 4200),
      s('Then ', 'I see the order total', 'I see the order total', 400),
    ],
    passOutput: { 2: ['Pricing service responded in 2.4s'] },
    failIn: (r) =>
      [2, 5, 8].includes(r)
        ? {
            step: 2,
            error: 'The element that matches the specified selector is not visible.\n\n   Browser: Chrome 131.0.0.0 / Windows 10\n\n   > 16 |  await t.click(Selector(\'#view-total\'));\n\n   at <anonymous> (features/step_definitions/checkout.steps.js:16:11)',
            output: ['Pricing spinner still visible after 3s'],
            ms: 13200,
          }
        : undefined,
  },
  {
    name: 'Apply a coupon',
    line: 11,
    steps: [
      login,
      s('Given ', 'I have an item in the cart', 'I have an item in the cart', 900),
      s('When ', 'I apply coupon "SAVE10"', 'I apply coupon', 1200),
      s('Then ', 'the discount is shown', 'the discount is shown', 300),
    ],
    failIn: (r) =>
      [3, 7].includes(r)
        ? {
            step: 2,
            error: "The specified selector does not match any element in the DOM tree.\n\n > | Selector('button')\n   |   .nth(2)\n\n   at <anonymous> (features/step_definitions/checkout.steps.js:31:11)",
            output: ['Promo banner displayed above the cart'],
          }
        : undefined,
  },
  {
    name: 'Register a new customer',
    line: 16,
    steps: [login, s('When ', 'I register a new customer', 'I register a new customer', 700), s('Then ', 'the customer is saved', 'the customer is saved', 300)],
    failIn: (r) =>
      [4, 9].includes(r) ? { step: 1, error: 'Error: Request failed with status code 409: customer shopper.test@example.com already exists' } : undefined,
  },
  {
    name: 'Subscription renewal price is calculated',
    line: 20,
    steps: [
      login,
      s('When ', 'I request the renewal price for subscription "S-55120"', 'I request the renewal price for subscription', 900),
      s('Then ', 'I see the renewal price', 'I see the renewal price', 100),
    ],
    failIn: (r) => ([6, 10].includes(r) ? { step: 1, error: 'Error: Request failed with status code 500 (Internal Server Error) from POST /api/subscription/renew' } : undefined),
  },
  {
    name: 'Cancel an order',
    line: 24,
    steps: [login, s('When ', 'I cancel order "O-55120"', 'I cancel order', 800), s('Then ', 'the refund is shown', 'the refund is shown', 200)],
    failIn: () => ({ step: 2, error: 'AssertionError: expected 0 to deeply equal 120' }),
  },
  ...['33101|South', '98101|West'].map((row, i) => {
    const [zip, region] = row.split('|');
    return {
      name: 'Shipping region for zip',
      line: 35 + i,
      steps: [
        login,
        s('When ', `I enter shipping zip "${zip}"`, 'I enter shipping zip', 1700),
        s('Then ', `the region is "${region}"`, 'the region is', 200),
      ],
    } satisfies ScenarioSpec;
  }),
];

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

for (let run = 1; run <= RUNS; run++) {
  const start = new Date(Date.UTC(2026, 10, 14 + run, 3, 0, 0));
  let t = start.getTime();
  const elements = SCENARIOS.map((sc) => {
    const failure = sc.failIn?.(run);
    const steps = [
      { keyword: 'Before', hidden: true, result: { status: 'passed', duration: 150_000_000 } },
      ...sc.steps.map((st, i) => {
        let status = 'passed';
        if (failure) status = i < failure.step ? 'passed' : i === failure.step ? 'failed' : 'skipped';
        const ms = status === 'skipped' ? 0 : i === failure?.step ? failure.ms ?? st.ms : st.ms;
        const output = i === failure?.step ? failure.output : !failure ? sc.passOutput?.[i] : undefined;
        return {
          keyword: st.kw,
          name: st.name,
          line: sc.line + 1 + i,
          match: { location: loc(st.def) },
          result: { status, duration: ms * 1_000_000, ...(status === 'failed' ? { error_message: failure!.error } : {}) },
          ...(output ? { output } : {}),
        };
      }),
      { keyword: 'After', hidden: true, result: { status: 'passed', duration: 80_000_000 } },
    ];
    const el = {
      id: `checkout;${sc.name.toLowerCase().replace(/\W+/g, '-')}`,
      keyword: sc.name === 'Shipping region for zip' ? 'Scenario Outline' : 'Scenario',
      line: sc.line,
      name: sc.name,
      type: 'scenario',
      start_timestamp: new Date(t).toISOString(),
      steps,
    };
    t += sc.steps.reduce((a, st) => a + st.ms, 0) + 500;
    return el;
  });
  const report = [{ id: 'checkout', uri: 'features/checkout.feature', keyword: 'Feature', name: 'Checkout', line: 1, elements }];
  const file = join(OUT, `nightly-${String(run).padStart(2, '0')}.cucumber.json`);
  writeFileSync(file, JSON.stringify(report, null, 2));
  writeFileSync(`${file}.meta.json`, JSON.stringify({ commit: 'c0ffee1', runId: `nightly-${run}`, agent: 'ui-agent-01' }, null, 2));
}
console.log(`Wrote ${RUNS} Cucumber JSON runs to ${OUT}`);
