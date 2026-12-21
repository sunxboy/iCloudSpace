import { Alert, Button, CopyButton } from '../../components/ui'
import type { MailoutDiagnostic } from '../../control/mailout-contracts'
import type { MailComposerState } from './use-mail-composer'

function MailDiagnostic({ value }: { value: MailoutDiagnostic }) {
  return <dl><dt>阶段</dt><dd>{value.stage}</dd>{value.operation && <><dt>子操作</dt><dd>{value.operation}</dd></>}{value.kind && <><dt>原因</dt><dd>{value.kind}</dd></>}{value.attempts && <><dt>尝试次数</dt><dd>{value.attempts}</dd></>}{value.transport_phase && <><dt>传输阶段</dt><dd>{value.transport_phase}</dd></>}{value.transport_reason && <><dt>传输原因</dt><dd>{value.transport_reason}</dd></>}{value.http_status && <><dt>服务状态</dt><dd>{value.http_status}</dd></>}{value.provider_code && <><dt>服务代码</dt><dd>{value.provider_code}</dd></>}</dl>
}

function RecoveryAlert({ composer }: { composer: MailComposerState }) {
  const { receipt, composition } = composer
  if (!receipt.recoveryBlocked) return null
  return <Alert tone="warning"><div className="stack"><span>请保留浏览器数据；恢复存储访问后重新打开。现在仅可查询原结果。</span>{receipt.recoveryKeys?.map(key => <div key={key} className="stack"><code className="mono break-all">{key}</code><div className="row-actions"><CopyButton value={key} label="复制原发送编号" /><Button variant="outline" disabled={Boolean(receipt.pending)} onClick={() => void composition.querySubmission(key)}>查询此原发送结果</Button></div></div>)}{receipt.recoveryContextKeys?.map(key => <div key={'context:' + key} className="stack"><code className="mono break-all">{key}</code><div className="row-actions"><CopyButton value={key} label="复制原准备编号" /><Button variant="outline" disabled={Boolean(receipt.pending)} onClick={() => void composition.readContext(false, key)}>查询此原准备结果</Button></div></div>)}</div></Alert>
}

function SubmissionDetails({ composer }: { composer: MailComposerState }) {
  const { receipt } = composer
  const { submitted, requestId } = composer.view
  if (!submitted) return null
  return <details className="operation-details composer-operation"><summary>发送记录与技术详情</summary><div className="stack"><code className="mono break-all">{requestId}</code><CopyButton value={requestId} label="复制发送编号" /><p>此编号用于查询原结果。结果未知时不会自动重发；关闭后可以重新打开此邮箱的撰写窗口查看。</p>{receipt.submission?.code && <p>{receipt.submission.code}</p>}{receipt.submission?.diagnostic && <MailDiagnostic value={receipt.submission.diagnostic} />}</div></details>
}

function ContextDetails({ composer }: { composer: MailComposerState }) {
  const { receipt, composition } = composer
  if (!receipt.contextKey || composer.view.submitted) return null
  return <details className="operation-details composer-operation"><summary>此前的准备记录</summary><div className="stack"><p>查看历史准备结果，不会发送邮件。</p><Button variant="outline" disabled={!!receipt.pending} onClick={() => void composition.readContext(false)}>查看原准备结果</Button><code className="mono break-all">{receipt.contextKey}</code>{receipt.context?.code && <p>{receipt.context.code}</p>}{receipt.context?.diagnostic && <MailDiagnostic value={receipt.context.diagnostic} />}</div></details>
}

/** Error alert, blocked-recovery query paths and the technical-detail
 * disclosures that sit below whichever view is showing. */
export function ComposerDetails({ composer }: { composer: MailComposerState }) {
  const { error, receipt } = composer
  return <>
    {Boolean(error || receipt.error) && <Alert error={error || receipt.error} attention="focus" />}
    <RecoveryAlert composer={composer} />
    <SubmissionDetails composer={composer} />
    <ContextDetails composer={composer} />
  </>
}
