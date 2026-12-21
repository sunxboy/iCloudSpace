import { FileImage, Paperclip, Type, Bold, Italic, Heading2, List, Quote, Link, Code, Table2 } from 'lucide-react'
import { Alert, Button, Field, Input, Select, Textarea } from '../../components/ui'
import type { ComposerDraft as Draft } from '../../mail/compose-adapter'
import { sizeLabel } from './model'
import { AttachmentList } from './attachments'
import type { MailComposerState } from './use-mail-composer'

const tools = [
  { label: '粗体', icon: Bold, md: ['**', '**'], html: ['<strong>', '</strong>'] },
  { label: '斜体', icon: Italic, md: ['*', '*'], html: ['<em>', '</em>'] },
  { label: '标题', icon: Heading2, md: ['\n## ', '\n'], html: ['<h2>', '</h2>'] },
  { label: '列表', icon: List, md: ['\n- ', '\n'], html: ['<ul><li>', '</li></ul>'] },
  { label: '引用', icon: Quote, md: ['\n> ', '\n'], html: ['<blockquote>', '</blockquote>'] },
  { label: '链接', icon: Link, md: ['[', '](https://example.com)'], html: ['<a href="https://example.com">', '</a>'] },
  { label: '代码', icon: Code, md: ['\n```\n', '\n```\n'], html: ['<pre><code>', '</code></pre>'] },
  { label: '表格', icon: Table2, md: ['\n| 标题 | 内容 |\n| --- | --- |\n| ', ' | 内容 |\n'], html: ['<table><tr><th>标题</th><th>内容</th></tr><tr><td>', '</td><td>内容</td></tr></table>'] },
]

function HeaderFields({ composer }: { composer: MailComposerState }) {
  const { draft, issue, refs, actions } = composer
  const { locked } = composer.view
  return <div className="composer-header-fields">
    <Field label="收件人" description={issue?.field === 'to' && <span className="composer-field-error" role="alert">{issue.message}</span>}><Input ref={refs.recipient} type="email" autoComplete="off" value={draft.to} disabled={locked} aria-invalid={issue?.field === 'to'} placeholder="填写对方的邮箱地址" onChange={event => actions.changeDraft({ to: event.target.value })} /></Field>
    <Field label="主题" description={issue?.field === 'subject' && <span className="composer-field-error" role="alert">{issue.message}</span>}><Input ref={refs.subject} value={draft.subject} maxLength={998} disabled={locked} aria-invalid={issue?.field === 'subject'} placeholder="为这封邮件写个主题" onChange={event => actions.changeDraft({ subject: event.target.value })} /></Field>
  </div>
}

function EditorActions({ composer }: { composer: MailComposerState }) {
  const { draft, reading, formatOptions, setFormatOptions, refs } = composer
  const { locked } = composer.view
  return <>
    <div ref={refs.editorActions} className="composer-editor-actions">
      <Button data-composer-attach variant="ghost" size="sm" disabled={locked} onClick={() => refs.files.current?.click()}><Paperclip size={15} />{reading ? '读取中…' : '附件'}</Button>
      <Button variant="ghost" size="sm" disabled={locked} onClick={() => refs.images.current?.click()}><FileImage size={15} />图片</Button>
      <Button className="composer-format-toggle" variant="ghost" size="sm" aria-expanded={formatOptions} aria-controls="composer-format-options" disabled={locked} onClick={() => setFormatOptions(value => !value)}><Type size={15} />{draft.body_format === 'text' ? '格式选项' : draft.body_format === 'markdown' ? 'Markdown' : 'HTML 源码'}</Button>
    </div>
    <div id="composer-format-options" className="composer-format-reveal" data-open={formatOptions} inert={!formatOptions} aria-hidden={!formatOptions}><div><div className="composer-format-options"><Select aria-label="正文格式" value={draft.body_format} disabled={locked || !formatOptions} onChange={event => composer.actions.changeDraft({ body_format: event.target.value as Draft['body_format'] })}><option value="text">纯文本</option><option value="markdown">Markdown 排版</option><option value="html">HTML 源码</option></Select><span>{draft.body_format === 'text' ? '直接输入文字即可。排版和源码格式可按需选择。' : '这里编辑的是格式标记，点击预览查看收件人看到的效果。'}</span></div></div></div>
  </>
}

function FormatTools({ composer }: { composer: MailComposerState }) {
  const { draft, actions } = composer
  const { locked } = composer.view
  if (draft.body_format === 'text') return null
  return <div className="composer-format-tools" role="group" aria-label="正文格式工具">{tools.map(tool => <Button key={tool.label} size="icon-sm" variant="ghost" title={tool.label} aria-label={tool.label} disabled={locked} onMouseDown={event => event.preventDefault()} onClick={() => { const [prefix, suffix] = draft.body_format === 'html' ? tool.html : tool.md; actions.insertAtCursor(prefix, suffix) }}><tool.icon size={15} /></Button>)}<span className="composer-help">选中文字后设置格式</span></div>
}

/** Writing view: header fields, editor paper (drag/drop, paste, format
 * tools, attachments) and the hidden file inputs behind the toolbar. */
export function WritingView({ composer }: { composer: MailComposerState }) {
  const { draft, issue, dragging, setDragging, setFormatOptions, editingRetry, refs, actions } = composer
  const { locked } = composer.view
  return <div key="writing" className="composer-writing composer-view-enter">
    {editingRetry && <div className="composer-retry-note">上次邮件未发送成功。修改后点击「重新发送」才会提交新请求。</div>}
    <HeaderFields composer={composer} />
    <div className="composer-paper" data-dragging={dragging} onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); if (!locked) setDragging(true) } }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }} onDrop={event => { event.preventDefault(); setDragging(false); if (!locked) void actions.addFiles(Array.from(event.dataTransfer.files)) }}>
      <EditorActions composer={composer} />
      <FormatTools composer={composer} />
      <Textarea ref={refs.editor} aria-label={draft.body_format === 'html' ? 'HTML 正文源码' : '正文'} aria-invalid={issue?.field === 'body'} aria-describedby={issue?.field === 'body' ? 'composer-body-error' : undefined} rows={9} value={draft.text} disabled={locked} placeholder="在这里写下你想说的话…" className={draft.body_format === 'html' ? 'composer-body-input mono' : 'composer-body-input'} onChange={event => actions.changeDraft({ text: event.target.value })} onPaste={actions.pasteImages} />
      {issue?.field === 'body' && <p id="composer-body-error" className="composer-field-error" role="alert">{issue.message}</p>}
      {dragging && <div className="composer-drop-hint">松开即可添加附件</div>}
      <AttachmentList composer={composer} showRemove />
      <div className="composer-writing-hint"><span>{draft.attachments.length ? `${draft.attachments.length} / 10 个附件 · ${sizeLabel(draft.attachments.reduce((sum, file) => sum + file.size, 0))} / 10 MiB` : '可拖入文件，或粘贴图片'}</span><span>{draft.text.length.toLocaleString()} 字符</span></div>
    </div>
    {issue?.field === 'attachments' && <Alert tone="warning" attention="focus">{issue.message}</Alert>}
    <input ref={refs.files} hidden type="file" multiple disabled={locked} onChange={event => { void actions.addFiles(Array.from(event.target.files || [])); event.target.value = '' }} />
    <input ref={refs.images} hidden type="file" multiple accept="image/png,image/jpeg,image/gif,image/webp" disabled={locked} onChange={event => { setFormatOptions(true); void actions.addFiles(Array.from(event.target.files || []), true); event.target.value = '' }} />
    <p className="composer-help composer-draft-note">草稿仅保留在当前窗口，关闭前请确认内容。</p>
  </div>
}
