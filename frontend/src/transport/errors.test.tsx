// Characterization tests for transport/errors.ts (Cycle 9, test-first).
import { describe, expect, it } from 'vitest'
import {
  ControlError, HttpError, InvalidResponseError, RequestConfigurationError,
  TransportError, controlErrorMessage,
} from './errors.ts'

describe('error classes', () => {
  it('carry category/code/context and freeze a copy of resource', () => {
    const resource = { kind: 'account' as const, id: '1' }
    const error = new ControlError('http', 'X', 'msg', { requestKey: 'k', outcome: 'unknown', resource })
    expect(error.category).toBe('http')
    expect(error.requestKey).toBe('k')
    expect(error.outcome).toBe('unknown')
    expect(error.resource).toEqual(resource)
    expect(error.resource).not.toBe(resource)
    expect(Object.isFrozen(error.resource)).toBe(true)
  })
  it('subclasses set names, categories and default codes/messages', () => {
    expect(new RequestConfigurationError('BAD').category).toBe('request')
    const http = new HttpError(409)
    expect(http.code).toBe('http_error')
    expect(http.status).toBe(409)
    expect(http.kind).toBeUndefined()
    const detailed = new HttpError(409, {}, { kind: 'conflict', code: 'ACCOUNT_REVISION_CONFLICT' })
    expect(detailed.code).toBe('ACCOUNT_REVISION_CONFLICT')
    expect(detailed.kind).toBe('conflict')
    expect(new TransportError('aborted').message).toContain('canceled')
    expect(new TransportError('network').message).toContain('did not complete')
    expect(new TransportError('body_read').code).toBe('body_read')
    expect(new InvalidResponseError('bad').category).toBe('invalid_response')
  })
})

describe('controlErrorMessage', () => {
  it('unknown-outcome codes win outright, even over outcome=unknown', () => {
    const error = new HttpError(500, { outcome: 'unknown' }, { kind: 'k', code: 'MAIL_REQUEST_UNKNOWN' })
    expect(controlErrorMessage(error)).toBe('邮件准备或发信结果尚未确认，请查询原请求，不要再次提交。')
  })
  it('known codes map to their message; outcome=unknown appends the do-not-resubmit suffix', () => {
    expect(controlErrorMessage(new HttpError(401, {}, { kind: 'k', code: 'SESSION_REQUIRED' })))
      .toBe('管理会话已失效，请重新登录。')
    const unknown = new HttpError(409, { outcome: 'unknown' }, { kind: 'k', code: 'ACCOUNT_REVISION_CONFLICT' })
    expect(controlErrorMessage(unknown)).toContain('主号设置已变化')
    expect(controlErrorMessage(unknown)).toContain('不要重复提交')
    const bare = new ControlError('http', 'NOPE', 'm', { outcome: 'unknown' })
    expect(controlErrorMessage(bare)).toBe('本次操作结果尚未确认，请查询原请求，不要重复提交。')
  })
  it('does not treat inherited Object properties as known codes', () => {
    expect(controlErrorMessage(new ControlError('request', 'toString', 'm')))
      .toBe('请求尚未发出，请核对输入和当前页面。')
    expect(controlErrorMessage(new ControlError('request', 'constructor', 'm')))
      .toBe('请求尚未发出，请核对输入和当前页面。')
  })
  it('falls back by category for unknown codes', () => {
    expect(controlErrorMessage(new RequestConfigurationError('X'))).toContain('请求尚未发出')
    expect(controlErrorMessage(new TransportError('aborted'))).toContain('请求已取消')
    expect(controlErrorMessage(new TransportError('network'))).toContain('连接中断')
    expect(controlErrorMessage(new TransportError('body_read'))).toContain('连接中断')
    expect(controlErrorMessage(new InvalidResponseError('X'))).toContain('无法核实返回结果')
  })
  it('falls back by HTTP status for unknown http codes', () => {
    const cases: Array<[number, string]> = [
      [401, '管理会话已失效'], [403, '安全校验'], [404, '已不可用'], [409, '数据已变化'],
      [413, '超过限制'], [429, '过于频繁'], [500, '服务暂不可用'], [503, '服务暂不可用'],
      [418, '请求未能完成'], [400, '请求未能完成'],
    ]
    for (const [status, text] of cases)
      expect(controlErrorMessage(new HttpError(status))).toContain(text)
  })
})
