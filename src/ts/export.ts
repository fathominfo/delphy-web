import { SharedState } from "./sharedstate";
import { MccExporter } from "./mccexporter";
import { ColorOption } from "./ui/common";
import { MccConfig } from "./ui/mccconfig";

// TODO:
// copy the vertical spacing config to pdf/png export
// find out where in .less is the settings for .mcc-opt-list, maybe restyle them
// default coloring should be confidence — always copy from sharestate.mccconfig
// size by tip counts => wire it in

export type ExportFormat = "pdf" | "png" | "newick";
export type ExportOptions = {
  colorOption: ColorOption;
  ySpacing: MccConfig["ySpacing"];
  branchWidthByTips: boolean;
};
const SIZE_BY_TIPS_ID = "export-size-by-tips";

const EXPORT_BUTTON_IDS: Record<ExportFormat, string> = {
  png: "export-png-btn",
  pdf: "export-pdf-btn",
  newick: "export-newick-btn",
};

// ------ web UI --------------
export function downloadUrl(href: string, filename: string): void {
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => a.remove(), 10000);
}

export function setupDownload(sharedState: SharedState, container: HTMLElement): () => void {
  const toggleBtn = container.querySelector(".toggle") as HTMLButtonElement;
  const panel = container.querySelector(".mcc-options-panel") as HTMLDivElement;
  if (!toggleBtn || !panel) {
    throw new Error("mcc-display-options is missing its toggle button or options panel");
  }

  const disposeToggle = setupPanelToggle(container, toggleBtn, panel, sharedState);
  setupExportButtons(panel, sharedState);
  return disposeToggle;
}

function getColorRadios(panel: HTMLElement): HTMLInputElement[] {
  return Array.from(
    panel.querySelectorAll<HTMLInputElement>('input[name="mcc-opt--color"]')
  );
}
function buildExportOptions(panel: HTMLElement, sharedState: SharedState): ExportOptions {
  const { colorOption, metadataField, ySpacing } = sharedState.mccConfig;

  let color = colorOption;
  if (color === ColorOption.none || (color === ColorOption.metadata && metadataField === null)) {
    color = ColorOption.confidence;
  }

  const sizeToggle = panel.querySelector<HTMLInputElement>(`#${SIZE_BY_TIPS_ID}`);
  return {
    colorOption: color,
    ySpacing,
    branchWidthByTips: sizeToggle ? sizeToggle.checked : true,
  };
}

function setupPanelToggle(
  container: HTMLElement,
  button: HTMLButtonElement,
  panel: HTMLDivElement,
  sharedState: SharedState
): () => void {
  button.addEventListener("click", () => {
    // color by metadata only makes sense if metadata is loaded
    const hasMetadata = !!sharedState.mccConfig.metadataField;
    const radios = getColorRadios(panel);
    const metadataRadio = radios.find(r => r.value === "metadata");
    const credibilityRadio = radios.find(r => r.value === "confidence");

    if (metadataRadio) {
      metadataRadio.disabled = !hasMetadata;
      metadataRadio.parentElement?.classList.toggle("disabled", !hasMetadata);
      if (!hasMetadata && metadataRadio.checked && credibilityRadio) {
        metadataRadio.checked = false;
        credibilityRadio.checked = true;
        credibilityRadio.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }

    button.classList.toggle("active");
    panel.classList.toggle("expanded");
  });

  const onDocClick = (event: MouseEvent) => {
    if (!panel.classList.contains("expanded")) return;
    if (container.contains(event.target as Node)) return;
    panel.classList.remove("expanded");
    button.classList.remove("active");
  };
  document.addEventListener("click", onDocClick);
  return () => document.removeEventListener("click", onDocClick);
}

function setupExportButtons(panel: HTMLElement, sharedState: SharedState): void {
  const buttons = (Object.keys(EXPORT_BUTTON_IDS) as ExportFormat[]).map(format => ({
    format,
    el: panel.querySelector(`#${EXPORT_BUTTON_IDS[format]}`) as HTMLButtonElement,
  }));
  let exporting = false;

  const setDisabled = (disabled: boolean) =>
    buttons.forEach(({ el }) => { el.disabled = disabled; });

  buttons.forEach(({ format, el }) => {
    el.addEventListener("click", async (event) => {
      event.preventDefault();
      if (exporting) return;

      exporting = true;
      setDisabled(true);
      try {
        const options = buildExportOptions(panel, sharedState);
        await new MccExporter().export(format, sharedState, options);
      } catch (err) {
        console.error("Export failed: ", err);
      } finally {
        exporting = false;
        setDisabled(false);
      }
    });
  });
}