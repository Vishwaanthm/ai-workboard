import { Component, type ReactNode } from 'react'
import { Callout } from '@/components/ui/callout'

/**
 * Keeps the lab page alive when the optional console panel fails. The panel is a lazy chunk: offline, or after a
 * redeploy removed the old file, React.lazy rejects while rendering. Without this boundary the route-level error
 * page would replace the whole lab, including its steps, checkboxes and expected outcome.
 */
export class LabPanelBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <Callout title="The console lab panel could not load" tone="caution" className="mt-6">
        <p>Your steps and progress below still work. Please reload the page to try the console panel again.</p>
      </Callout>
    )
  }
}
