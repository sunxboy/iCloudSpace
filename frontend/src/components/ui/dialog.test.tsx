// Characterization tests for Dialog open/closed rendering and close button.
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './dialog'

afterEach(() => { cleanup() })

describe('Dialog', () => {
  it('renders content with a 关闭 button when open', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>标题</DialogTitle>
          <DialogDescription>说明</DialogDescription>
        </DialogContent>
      </Dialog>,
    )
    expect(screen.getByText('标题')).toBeInTheDocument()
    expect(screen.getByText('说明')).toBeInTheDocument()
    expect(screen.getByText('关闭')).toBeInTheDocument()
  })
  it('can hide the close button', () => {
    render(
      <Dialog open>
        <DialogContent showCloseButton={false}>
          <DialogTitle>标题</DialogTitle>
        </DialogContent>
      </Dialog>,
    )
    expect(screen.getByText('标题')).toBeInTheDocument()
    expect(screen.queryByText('关闭')).toBeNull()
  })
  it('renders no content when closed', () => {
    render(
      <Dialog open={false}>
        <DialogContent>
          <DialogTitle>标题</DialogTitle>
        </DialogContent>
      </Dialog>,
    )
    expect(screen.queryByText('标题')).toBeNull()
  })
})
