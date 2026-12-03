import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/app/App';
import { ErrorBoundary } from '@/components/feedback/ErrorBoundary';

describe('AIRHARP Phase 0 App Shell', () => {
  beforeEach(() => {
    window.location.hash = '#/';
  });

  it('renders the landing screen and navigates cleanly to and from the instrument shell', async () => {
    const user = userEvent.setup();
    render(<App />);

    expect(
      screen.getByRole('heading', { name: /play the space between your hands/i }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /enter instrument/i }));

    expect(
      screen.getByRole('heading', { name: /choose your spatial input/i }),
    ).toBeInTheDocument();
    expect(window.location.hash).toBe('#/instrument');

    await user.click(screen.getByRole('button', { name: /exit instrument/i }));
    expect(
      screen.getByRole('heading', { name: /play the space between your hands/i }),
    ).toBeInTheDocument();
  });

  it('opens and closes the system status drawer with real capability readouts', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: /system status/i }));

    const dialog = screen.getByRole('dialog', { name: /system status/i });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText(/secure context/i)).toBeInTheDocument();
    expect(screen.getByText(/webgl2 renderer/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /re-check/i }));
    expect(dialog).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /close system status/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('renders a recovery UI when a child throws inside ErrorBoundary', async () => {
    const user = userEvent.setup();
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let shouldThrow = true;

    function FaultyComponent() {
      if (shouldThrow) {
        throw new Error('Simulated render failure');
      }
      return <div>Recovered safely</div>;
    }

    render(
      <ErrorBoundary>
        <FaultyComponent />
      </ErrorBoundary>,
    );

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText(/simulated render failure/i)).toBeInTheDocument();

    shouldThrow = false;
    await user.click(screen.getByRole('button', { name: /return to safe view/i }));
    expect(screen.getByText(/recovered safely/i)).toBeInTheDocument();

    consoleErrorSpy.mockRestore();
  });
});
