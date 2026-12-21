// Characterization tests for Sheet open/closed rendering, side classes
// and close button (Cycle 12 breadth, before SheetSurface extraction).
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from './sheet'

afterEach(() => { cleanup() })

describe('Sheet', () => {
  it('renders content with a 关闭 button when open (right side default)', () => {
    const { container } = render(
      <Sheet open>
        <SheetContent>
          <SheetTitle>标题</SheetTitle>
          <SheetDescription>说明</SheetDescription>
        </SheetContent>
      </Sheet>,
    )
    expect(screen.getByText('标题')).toBeInTheDocument()
    expect(screen.getByText('说明')).toBeInTheDocument()
    expect(screen.getByText('关闭')).toBeInTheDocument()
    const content = container.ownerDocument.querySelector('[data-slot="sheet-content"]')
    expect(content?.className).toContain('right-3')
    expect(container.ownerDocument.querySelector('[data-slot="sheet-overlay"]')).not.toBeNull()
  })
  it('applies left side classes and can hide the close button', () => {
    const { container } = render(
      <Sheet open>
        <SheetContent side="left" showCloseButton={false}>
          <SheetTitle>左侧</SheetTitle>
        </SheetContent>
      </Sheet>,
    )
    expect(screen.getByText('左侧')).toBeInTheDocument()
    expect(screen.queryByText('关闭')).toBeNull()
    const content = container.ownerDocument.querySelector('[data-slot="sheet-content"]')
    expect(content?.className).toContain('left-0')
    expect(content?.className).not.toContain('right-3')
  })
  it('renders no content when closed', () => {
    render(
      <Sheet open={false}>
        <SheetContent>
          <SheetTitle>标题</SheetTitle>
        </SheetContent>
      </Sheet>,
    )
    expect(screen.queryByText('标题')).toBeNull()
  })
})
