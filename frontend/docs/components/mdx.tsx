import defaultMdxComponents from 'fumadocs-ui/mdx';
import type { MDXComponents } from 'mdx/types';
import { OpenAPIDownload } from './openapi-download';
import { ChangelogRelease } from './changelog-release';
import { AgentInstall } from './agent-install';
import { ServerSetting } from './server-setting';
import { ChangeFlow } from './change-flow';

export function getMDXComponents(components?: MDXComponents): MDXComponents {
  return {
    ...defaultMdxComponents,
    OpenAPIDownload,
    ChangelogRelease,
    AgentInstall,
    ServerSetting,
    ChangeFlow,
    ...components,
  };
}
