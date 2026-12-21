import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'

function Hello() {
  return <div>hello</div>
}

describe('smoke', () => {
  it('renders hello in jsdom with React 19', () => {
    render(<Hello />)
    expect(screen.getByText('hello')).toBeInTheDocument()
  })
})
