import type { ReactElement } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, Tooltip, XAxis, YAxis } from 'recharts';
import { Grid } from '@astryxdesign/core/Grid';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import type { MetricsDocuments } from './metrics-api';
import {
  AXIS, CATEGORICAL, ChartCard, ChartTooltip, GRID_STROKE, StatTile, TableCard, bucketLabel, formatAverage, formatCount, formatMs, formatPercent,
  numberColumn, textColumn, type TableRow,
} from './metrics-cards';

type Ai = MetricsDocuments['ai'];

const TOP_TOOLS = 10;
const TOOL_AXIS_WIDTH = 140;
const TOKEN_LINES = [
  { key: 'input', name: 'Input', color: CATEGORICAL.blue },
  { key: 'output', name: 'Output', color: CATEGORICAL.orange },
  { key: 'cached_input', name: 'Cached input', color: CATEGORICAL.teal },
] as const;
const MODEL_COLUMNS = [
  textColumn('model', 'Model'),
  numberColumn('turns', 'Turns'),
  numberColumn('input', 'Input'),
  numberColumn('output', 'Output'),
  numberColumn('cached_input', 'Cached input'),
];
const INTENT_COLUMNS = [
  textColumn('intent', 'Intent'),
  numberColumn('turns', 'Turns'),
  numberColumn('rate', 'Success rate'),
  numberColumn('p95', 'p95 total'),
];
const STREAM_COLUMNS = [
  textColumn('metric', 'Metric'),
  numberColumn('turns', 'Turns measured'),
  numberColumn('p50', 'p50'),
  numberColumn('p95', 'p95'),
];

function tiles({ turns, cache_hit_ratio: cache, avg_steps: steps, avg_output_tokens: output, interrupted_rate: interrupted, tokens, streaming }: Ai): Array<{ label: string; value: string }> {
  return [
    { label: 'Turns', value: formatCount(turns) },
    { label: 'Cache hit', value: formatPercent(cache) },
    { label: 'Avg steps', value: formatAverage(steps) },
    { label: 'Avg output tokens', value: formatAverage(output) },
    { label: 'Interrupted rate', value: formatPercent(interrupted) },
    { label: 'Tokens in and out', value: `${formatCount(tokens.input)} / ${formatCount(tokens.output)}` },
    { label: 'Time to first token p50', value: formatMs(streaming.first_token_ms.p50) },
    { label: 'Output tokens/s p50', value: formatAverage(streaming.output_tokens_per_second.p50) },
  ];
}

function streamRows({ streaming }: Ai): TableRow[] {
  return [
    { id: 'first_token', metric: 'Time to first token (first text chunk)', turns: streaming.turns_first_token,
      p50: formatMs(streaming.first_token_ms.p50), p95: formatMs(streaming.first_token_ms.p95) },
    { id: 'inter_chunk_p50', metric: 'Inter-chunk gap, per-turn p50', turns: streaming.turns_inter_chunk,
      p50: formatMs(streaming.inter_chunk_p50_ms.p50), p95: formatMs(streaming.inter_chunk_p50_ms.p95) },
    { id: 'inter_chunk_p95', metric: 'Inter-chunk gap, per-turn p95', turns: streaming.turns_inter_chunk,
      p50: formatMs(streaming.inter_chunk_p95_ms.p50), p95: formatMs(streaming.inter_chunk_p95_ms.p95) },
    { id: 'output_rate', metric: 'Output tokens/s', turns: streaming.turns_output_rate,
      p50: formatAverage(streaming.output_tokens_per_second.p50), p95: formatAverage(streaming.output_tokens_per_second.p95) },
  ];
}

function TokensChart({ ai }: { ai: Ai }): ReactElement {
  const label = bucketLabel(ai.window.bucket);
  const { input, output, cached_input: cached } = ai.tokens;
  const summary = `Over the range: ${formatCount(input)} input, ${formatCount(output)} output and ${formatCount(cached)} cached input tokens.`;
  return (
    <ChartCard title="Tokens per bucket" summary={summary}>
      <LineChart data={ai.tokens_by_bucket}>
        <CartesianGrid vertical={false} stroke={GRID_STROKE} />
        <XAxis dataKey="t" tickFormatter={label} {...AXIS} />
        <YAxis allowDecimals={false} {...AXIS} />
        <Tooltip content={<ChartTooltip formatLabel={label} />} cursor={{ stroke: GRID_STROKE }} />
        <Legend />
        {TOKEN_LINES.map(({ key, name, color }) => (
          <Line key={key} dataKey={key} name={name} stroke={color} strokeWidth={2} dot={false} isAnimationActive={false} />
        ))}
      </LineChart>
    </ChartCard>
  );
}

function ToolsChart({ tools }: { tools: Ai['tools'] }): ReactElement {
  const top = tools.slice().sort((a, b) => b.count - a.count).slice(0, TOP_TOOLS);
  const summary = top.length === 0 ? 'No tool calls in the range.' : `Most used tools: ${top.map(({ tool, count }) => `${tool} ${count}`).join(', ')}.`;
  return (
    <ChartCard title="Tools by count" summary={summary}>
      <BarChart data={top} layout="vertical">
        <CartesianGrid horizontal={false} stroke={GRID_STROKE} />
        <XAxis type="number" allowDecimals={false} {...AXIS} />
        <YAxis type="category" dataKey="tool" width={TOOL_AXIS_WIDTH} {...AXIS} />
        <Tooltip content={<ChartTooltip />} />
        <Bar dataKey="count" name="Calls" fill={CATEGORICAL.purple} isAnimationActive={false} />
      </BarChart>
    </ChartCard>
  );
}

export function LensAi({ ai }: { ai: Ai }): ReactElement {
  const models = ai.by_model.map((row) => ({ ...row, id: row.model }));
  const intents = ai.intents.map(({ intent, turns, success_rate: rate, p95_total_ms: p95 }) => ({
    id: intent, intent, turns, rate: formatPercent(rate), p95: formatMs(p95),
  }));
  return (
    <VStack gap={6}>
      <Grid columns={{ minWidth: 190, repeat: 'fit' }} gap={4}>
        {tiles(ai).map((tile) => (
          <StatTile key={tile.label} {...tile} />
        ))}
      </Grid>
      <Grid columns={{ minWidth: 320, repeat: 'fit' }} gap={4}>
        <TokensChart ai={ai} />
        <ToolsChart tools={ai.tools} />
      </Grid>
      <TableCard title="Models" rows={models} columns={MODEL_COLUMNS} />
      <TableCard title="Intents" rows={intents} columns={INTENT_COLUMNS} />
      <TableCard
        title="Streaming latency and throughput"
        rows={streamRows(ai)}
        columns={STREAM_COLUMNS}
        note="Gateways can batch tokens into one chunk, so gaps are between chunks. The inter-chunk rows show the distribution across turns of each turn's own p50 or p95. Missing values were not measured."
      />
      <Text type="supporting">Tokens, cache, usage and latency aggregates only. Anonymous aggregates, never a person.</Text>
    </VStack>
  );
}
