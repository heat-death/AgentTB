export const SOURCE_BATCH_ACTIONS = {
  check: '检查版本',
  download: '下载锁定版本',
  apply: '应用上游更新',
};

export function sourceBatchBlock(source, action) {
  if (!source?.githubLinked) return '没有 GitHub 关联。';
  if (source.filesRemoved) return '文件在回收区，请先恢复。';
  if (action === 'download') {
    if (source.available) return '文件已在本地。';
    if (source.kind !== 'github') return '请从原来源取得文件。';
  }
  if (action === 'apply') {
    if (!source.available) return '请先下载锁定版本。';
    if (source.pinned) return '已锁定版本。';
    if (source.needsUpstreamAdoption) return '首次采用上游需先查看差异。';
    if (!source.canApplyUpstream) return '此来源只读，请先保存库内副本。';
  }
  return '';
}
