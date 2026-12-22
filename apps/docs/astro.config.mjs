// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import mermaid from 'astro-mermaid';
import starlightLlmsTxt from 'starlight-llms-txt';

// Published at the apex of openbob.fun (GitHub Pages with a custom domain, see public/CNAME), so base is '/'.
const REPO_URL = 'https://github.com/suzworx/openbob';

export default defineConfig({
  site: 'https://openbob.fun',
  base: '/',
  integrations: [
    // astro-mermaid must come before starlight so it sees ```mermaid fences first. It renders in the browser
    // and redraws when the reader switches between light and dark.
    mermaid({ theme: 'default', autoTheme: true }),
    starlight({
      title: 'OpenBob',
      description: 'Documentation for OpenBob: an open-source voice and chat assistant you can run yourself.',
      logo: { src: './src/assets/bob.webp' },
      favicon: '/favicon.png',
      head: [
        { tag: 'link', attrs: { rel: 'icon', href: '/favicon.ico', sizes: '48x48' } },
        { tag: 'link', attrs: { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' } },
      ],
      social: [{ icon: 'github', label: 'GitHub', href: REPO_URL }],
      editLink: { baseUrl: `${REPO_URL}/edit/main/apps/docs/` },
      lastUpdated: false,
      customCss: ['./src/styles/custom.css'],
      plugins: [
        starlightLlmsTxt({
          projectName: 'OpenBob',
          description:
            'OpenBob is an open-source voice and chat assistant: an ESP32 device, a web app and an iPhone app talking to one Node server with an AI SDK agent and Supabase Postgres.',
        }),
      ],
      sidebar: [
        {
          label: 'Start',
          items: [
            { label: 'What is OpenBob?', slug: 'start/what-is-openbob' },
            { label: 'Quickstart (10 min)', slug: 'start/quickstart' },
            { label: 'Your first device', slug: 'start/first-device' },
          ],
        },
        {
          label: 'Guides',
          items: [
            { label: 'Talk to Bob on the web', slug: 'guides/web-app' },
            { label: 'Share with Spaces', slug: 'guides/spaces' },
            { label: 'Safety rails for a space', slug: 'guides/safety-rails' },
            { label: 'Everyday features', slug: 'guides/features' },
            { label: 'Self-host OpenBob', slug: 'guides/self-hosting' },
            { label: 'Deploy to Google Cloud Run with Terraform', slug: 'guides/deploy-gcp' },
            { label: 'Choose models and voices', slug: 'guides/models-and-voices' },
            { label: 'Use Gemini or Vertex AI directly', slug: 'guides/google-provider' },
            { label: 'Use a self-hosted model server', slug: 'guides/self-hosted-models' },
            { label: 'Connect Google Workspace', slug: 'guides/google-workspace' },
            { label: 'Connect MCP tool servers', slug: 'guides/mcp-servers' },
            { label: 'Monitor and debug', slug: 'guides/observability' },
            { label: 'Export training data with consent', slug: 'guides/training-export' },
            { label: 'Fine-tune a small model with LoRA', slug: 'guides/lora-finetune' },
            { label: 'Measure token latency', slug: 'guides/token-latency-metrics' },
            { label: 'Run the evals', slug: 'guides/evals' },
            { label: 'Evaluate prompt-injection resistance', slug: 'guides/injection-eval' },
            { label: 'Eval scorecard', slug: 'guides/eval-scorecard' },
            { label: 'Upload evals to Braintrust', slug: 'guides/braintrust-eval-upload' },
            { label: 'Benchmark memory search', slug: 'guides/memory-search-bench' },
            { label: 'Roll out the memory gate', slug: 'guides/memory-gate-rollout' },
            { label: 'Coding agents', slug: 'guides/coding-agents' },
            { label: 'Compare models with the bench', slug: 'guides/model-bench' },
            {
              label: 'Troubleshooting',
              items: [
                { label: 'Server', slug: 'guides/troubleshooting/server' },
                { label: 'Web app', slug: 'guides/troubleshooting/web-app' },
                { label: 'Database and tests', slug: 'guides/troubleshooting/database' },
              ],
            },
          ],
        },
        {
          label: 'Hardware',
          items: [
            { label: 'Supported devices', slug: 'hardware/supported-devices' },
            { label: 'Flash from source', slug: 'hardware/flash-from-source' },
            { label: 'Set up and pair', slug: 'hardware/pairing' },
            { label: 'M5Stack Cardputer', slug: 'hardware/cardputer' },
            { label: 'Waveshare round display', slug: 'hardware/waveshare' },
            { label: 'Meta Portal (Bob box)', slug: 'hardware/meta-portal' },
            { label: 'Troubleshooting', slug: 'hardware/troubleshooting' },
          ],
        },
        {
          label: 'Concepts',
          items: [
            { label: 'Architecture', slug: 'concepts/architecture' },
            { label: 'Life of a voice turn', slug: 'concepts/life-of-a-voice-turn' },
            { label: 'The device protocol', slug: 'concepts/voice-protocol' },
            { label: 'Agent and tools', slug: 'concepts/agent-and-tools' },
            { label: 'Memory', slug: 'concepts/memory' },
            { label: 'Data and security', slug: 'concepts/data-and-security' },
            { label: 'Design decisions', slug: 'concepts/design-decisions' },
          ],
        },
        {
          label: 'Reference',
          items: [
            { label: 'Configuration', slug: 'reference/configuration' },
            { label: 'Device protocol messages', slug: 'reference/voice-protocol' },
            { label: 'HTTP API', slug: 'reference/http-api' },
            { label: 'Agent tools', slug: 'reference/agent-tools' },
            { label: 'Database tables', slug: 'reference/database' },
            { label: 'npm scripts', slug: 'reference/scripts' },
            { label: 'Glossary', slug: 'reference/glossary' },
          ],
        },
        {
          label: 'Contribute',
          items: [
            { label: 'How to contribute', slug: 'contribute/overview' },
            { label: 'Repo tour', slug: 'contribute/repo-tour' },
            {
              label: 'Components',
              collapsed: true,
              items: [
                { label: 'apps/api', slug: 'contribute/components/api' },
                { label: 'apps/ai', slug: 'contribute/components/ai' },
                { label: 'apps/ui-v2', slug: 'contribute/components/ui-v2' },
                { label: 'apps/cardputer', slug: 'contribute/components/cardputer' },
                { label: 'libs/bob-device', slug: 'contribute/components/bob-device' },
                { label: 'apps/ios', slug: 'contribute/components/ios' },
                { label: 'apps/mobile', slug: 'contribute/components/mobile' },
                { label: 'supabase/', slug: 'contribute/components/supabase' },
              ],
            },
            { label: 'Testing', slug: 'contribute/testing' },
            { label: 'Releases', slug: 'contribute/releases' },
            { label: 'Writing these docs', slug: 'contribute/docs' },
          ],
        },
      ],
    }),
  ],
});
