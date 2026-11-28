import type { CheckupFinding, CheckupFix } from "./windowTypes";

type T = (text: string, options?: Record<string, unknown>) => string;

/** "Window 3" ou "Windows 1, 2 and 4". */
export function windowsPhrase(t: T, numbers: number[]): string {
  if (numbers.length === 1) return t("Window {{n}}", { n: numbers[0] });
  return t("Windows {{list}}", { list: numbers.join(", ") });
}

/**
 * O título e a explicação de cada achado do checkup, em palavras simples.
 * Os `code` vêm de `diagnose` (platform/windows/window_checkup.rs); um código
 * que a tela não conhece mostra o próprio código, sem quebrar.
 */
export function findingCopy(t: T, f: CheckupFinding): { title: string; body: string } {
  const windows = windowsPhrase(t, f.windows);
  const monitors = f.monitors.join(", ");
  const w = f.size?.w ?? 0;
  const h = f.size?.h ?? 0;
  switch (f.code) {
    case "no_monitors":
      return {
        title: t("No monitor found"),
        body: t("Windows did not report any monitor to MultiAlt. Copy the report and send it to us."),
      };
    case "saved_monitor_missing":
      return {
        title: t("A ticked monitor is not connected"),
        body: t("The grid was set to a monitor that is not there now, so it uses the monitors that are."),
      };
    case "scale_mismatch":
      return {
        title: t("Monitors with different scaling"),
        body: t(
          "Monitors {{monitors}} use different scaling (Windows Settings › Display › Scale). A window changes size when it moves between them, so cells come out wrong. Use the same scale on all of them, or keep the grid on monitors with the same scale.",
          { monitors }
        ),
      };
    case "size_below_roblox_minimum":
      return {
        title: t("Your window size is below Roblox's minimum"),
        body: t(
          "Roblox keeps its window at about 800 × 600 or bigger, so {{w}} × {{h}} grows back and windows overlap. Turn on smaller windows to allow it.",
          { w, h }
        ),
      };
    case "no_windows":
      return {
        title: t("No Roblox window is open"),
        body: t("Open your accounts and run the checkup again to check the windows too."),
      };
    case "overlap":
      return {
        title: t("Windows on top of each other"),
        body: t("{{windows}} cover each other. Arrange them to put them side by side.", { windows }),
      };
    case "grid_too_small":
      return {
        title: t("Not enough room for every window"),
        body: t(
          "{{count}} windows do not fit on the ticked monitors, even at the smallest size. Use more monitors or open fewer windows.",
          { count: f.count }
        ),
      };
    case "outside_work_area":
      return {
        title: t("Windows off the screen or behind the taskbar"),
        body: t("Partly off the screen, behind the taskbar or split between two monitors: {{windows}}.", { windows }),
      };
    case "on_unselected_monitor":
      return {
        title: t("Windows on a monitor the grid does not use"),
        body: t("On monitor {{monitors}}, which is not ticked for the grid: {{windows}}.", { windows, monitors }),
      };
    case "maximized":
      return {
        title: t("Maximized windows"),
        body: t("Maximized, covering the others: {{windows}}. Arranging gives each one its cell again.", { windows }),
      };
    case "fullscreen":
      return {
        title: t("Windows in fullscreen"),
        body: t("In fullscreen: {{windows}}. Click the window, press F11 to leave fullscreen, then arrange.", { windows }),
      };
    case "larger_than_cell":
      return {
        title: t("Windows bigger than their cell"),
        body: t(
          "Bigger than the grid cell ({{w}} × {{h}}): {{windows}}. Roblox keeps its window at about 800 × 600 or bigger unless smaller windows are on.",
          { windows, w, h }
        ),
      };
    case "smaller_than_cell":
      return {
        title: t("Windows smaller than their cell"),
        body: t("Smaller than the grid cell ({{w}} × {{h}}): {{windows}}. Arrange them to give every window the same size.", {
          windows,
          w,
          h,
        }),
      };
    case "cell_shrunk_to_fit":
      return {
        title: t("Cells made smaller so every window fits"),
        body: t("To fit {{count}} windows, the grid uses {{w}} × {{h}}, smaller than your window size. This is expected.", {
          count: f.count,
          w,
          h,
        }),
      };
    case "minimized":
      return {
        title: t("Minimized windows: {{count}}", { count: f.count }),
        body: t("They keep their cell and come back to it when you open them."),
      };
    case "own_size_windows":
      return {
        title: t("Windows with their own size"),
        body: t(
          "From accounts with their own window size (launch exceptions in the account panel): {{windows}}. The grid leaves them where they are.",
          { windows }
        ),
      };
    case "auto_arrange_off":
      return {
        title: t("New windows are not arranged"),
        body: t("Arrange in grid on launch is off, so each new window opens where Roblox puts it."),
      };
    case "best_size_needs_pro":
      return {
        title: t("Best size is saved but needs PRO"),
        body: t("The grid uses your window size until PRO is active again."),
      };
    case "remember_positions_needs_watcher":
      return {
        title: t("Remember window positions needs the Watcher"),
        body: t("Turn on the Roblox Watcher in Settings › Watcher, otherwise no position is kept."),
      };
    case "all_good":
      return {
        title: t("Nothing wrong found"),
        body: t("If your windows still look wrong, copy the report and send it in a ticket on our Discord."),
      };
    default:
      return { title: f.code, body: "" };
  }
}

/** O texto do botão de cada correção. */
export function fixLabel(t: T, fix: CheckupFix, monitorLabel: (index: number) => number): string {
  switch (fix.kind) {
    case "arrangeNow":
      return t("Arrange now");
    case "selectMonitors": {
      const list = fix.monitors.map(monitorLabel).sort((a, b) => a - b);
      return list.length === 1
        ? t("Use only monitor {{n}}", { n: list[0] })
        : t("Use monitors {{list}}", { list: list.join(", ") });
    }
    case "selectAllMonitors":
      return t("Use all monitors");
    case "enableSmallCells":
      return t("Turn on smaller windows");
    case "enableAutoArrange":
      return t("Turn on arrange on launch");
    case "enableBestSize":
      return t("Turn on Best size");
  }
}
