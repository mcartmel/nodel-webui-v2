export interface TopologyGraphOutput {
  path: string;
  type: 'asset' | 'chunk';
  bytes: number;
  modules: string[];
  facadeModuleId: string | null;
  imports: string[];
  dynamicImports: string[];
}

export interface TopologyBundleGraph {
  schemaVersion: 1;
  outputs: TopologyGraphOutput[];
}

export function validateTopologyBundleGraph(graph: TopologyBundleGraph): true;
export function verifyTopologyReleaseAssets(options: { projectRoot: string; distRoot: string; graphPath: string }): Promise<{ assets: number; graphOutputs: number }>;
