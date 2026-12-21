// Characterization tests for TablePlaceholder loading/empty rendering.
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { TablePlaceholder } from './table-placeholder'

afterEach(() => { cleanup() })

const columns = [
  { key: 'a', label: '甲', width: 400 },
  { key: 'b', label: '乙', width: '200px' },
  { key: 'c', label: '丙', width: '50%' },
  { label: '丁' },
]

describe('TablePlaceholder', () => {
  it('renders skeleton rows sized to the summed column widths while loading', () => {
    const { container } = render(<TablePlaceholder columns={columns} loading rows={2} label="正在加载" />)
    expect(screen.getByRole('status')).toHaveTextContent('正在加载')
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    // 400 + 200px + 140 (percent) + 140 (unspecified) = 880
    expect(container.querySelector('table')).toHaveStyle({ minWidth: '880px' })
    expect(container.querySelectorAll('tbody tr')).toHaveLength(2)
    const firstRowCells = container.querySelectorAll('tbody tr')[0].querySelectorAll('td')
    expect(firstRowCells[0].querySelector('.w-3\\/4')).not.toBeNull()
    expect(firstRowCells[1].querySelector('.w-2\\/3')).not.toBeNull()
    expect(firstRowCells[2].querySelector('.w-1\\/2')).not.toBeNull()
  })
  it('floors the skeleton min width at 680', () => {
    const { container } = render(<TablePlaceholder columns={[{ label: '甲', width: 100 }]} loading />)
    expect(container.querySelector('table')).toHaveStyle({ minWidth: '680px' })
  })
  it('renders title, description and action spanning all columns when empty', () => {
    const { container } = render(
      <TablePlaceholder columns={columns} title="暂无匹配" description="调整筛选条件" action={<button>刷新</button>} />,
    )
    expect(screen.getByRole('heading', { name: '暂无匹配' })).toBeInTheDocument()
    expect(screen.getByText('调整筛选条件')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '刷新' })).toBeInTheDocument()
    expect(container.querySelector('tbody td')).toHaveAttribute('colspan', '4')
    expect(screen.queryByRole('status')).toBeNull()
  })
})
