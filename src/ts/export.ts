import { SharedState } from "./sharedstate";
import { MccExporter } from "./mccexporter"

export type ExportFormat = "pdf" | "png" | "newick";
type ExportColorOption = "none" | "metadata" | "credibility";
export type ExportOptions = {
  colorOption: ExportColorOption;
  branchWidthByTips: boolean;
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

export function setupDownload(sharedState: SharedState): void {
  const downloadBtn = document.querySelector(".nav-download-button") as HTMLButtonElement;
  const menu = document.querySelector(".mcc-download-menu") as HTMLDivElement;
  const form = document.querySelector("#mcc-download-form") as HTMLFormElement;

  setupMenuToggle(downloadBtn, menu, sharedState);
  setupBranchOptionsToggle(form);
  setupSubmit(form, sharedState);
}

function setupMenuToggle(button: HTMLButtonElement, menu: HTMLDivElement, sharedState: SharedState): void {
  button.addEventListener("click", () => {
    // color by metadata only makes sense if metadata is loaded
    const hasMetadata = !!sharedState.mccConfig.metadataField;
    const metadataRadio = menu.querySelector("#metadata-radio") as HTMLInputElement;
    metadataRadio.disabled = !hasMetadata;
    metadataRadio.parentElement?.classList.toggle("disabled", !hasMetadata);
    if (!hasMetadata) metadataRadio.checked = false;

    button.classList.toggle("active");
    menu.classList.toggle("expanded");
  });

  document.addEventListener("click", (event) => {
    if (!menu.classList.contains("expanded")) return;
    const target = event.target as Node;
    if (menu.contains(target) || button.contains(target)) return;
    menu.classList.remove("expanded");
    button.classList.remove("active");
  });
}

function setupBranchOptionsToggle(form: HTMLFormElement): void {
  const newickRadio = form.querySelector("#export-newick-radio") as HTMLInputElement;
  const colorBranches = form.querySelector("#color-branches") as HTMLFieldSetElement;
  const branchWidthInput = form.querySelector("#branch-stroke-width") as HTMLInputElement;

  const setDisabled = (disabled: boolean) => {
    colorBranches.querySelectorAll("input").forEach(el => { el.disabled = disabled; });
    colorBranches.querySelectorAll("label").forEach(el => el.classList.toggle("disabled", disabled));

    branchWidthInput.disabled = disabled;
    const wrapper = branchWidthInput.closest(".export-options-checkbox");
    wrapper?.classList.toggle("disabled", disabled);
    wrapper?.querySelectorAll("label").forEach(el => el.classList.toggle("disabled", disabled));
  };

  const sync = () => setDisabled(newickRadio.checked);
  form.querySelectorAll<HTMLInputElement>('input[name="export-format"]').forEach(radio => {
    radio.addEventListener("change", sync);
  });
  sync();
}

function readExportForm(form: HTMLFormElement): { format: ExportFormat; options: ExportOptions } {
  const data = new FormData(form);
  const color = data.get("branch-color");
  return {
    format: (data.get("export-format") ?? "pdf") as ExportFormat,
    options: {
      colorOption: color === "metadata" || color === "credibility" ? color : "none",
      branchWidthByTips: data.has("branch-width"),
    },
  };
}

function setupSubmit(form: HTMLFormElement, sharedState: SharedState): void {
  const submitBtn = form.querySelector('[type="submit"]') as HTMLButtonElement;
  let exporting = false;

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (exporting) return;

    const { format, options } = readExportForm(form);
    exporting = true;
    submitBtn.disabled = true;
    try {
      await new MccExporter(options).export(format, sharedState);
    } catch (err) {
      console.error("Export failed: ", err);
    } finally {
      exporting = false;
      submitBtn.disabled = false;
    }
  });
}
