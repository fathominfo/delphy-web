import { SharedState } from "./sharedstate";
import { PdfCanvas } from "./util/pdfcanvas";
import { MccExporter, PDF_FONT_SIZE } from "./mccexporter"
import { Context2d } from "jspdf";

export type Rect = { x: number; y: number; width: number; height: number };

export type Pdf = { canvas: PdfCanvas; ctx: Context2d };
export type CanvasCtx = Context2d | CanvasRenderingContext2D;

type LegendItem = { label: string; color: string };
export type LegendSpec = { heading: string; items: LegendItem[] };
export type LegendLayout = LegendSpec & {
  columnWidth: number;
  rowsPerColumn: number;
  width: number;
  height: number;
};

export type PageLayout = {
  area: Rect;
  tree: Rect;
  zoom: Rect | null;
  side: Rect;
  charts: {
    tree: Rect;
    zoom: Rect | null;
    labelY: number;
    separatorY: number;
  } | null;
};

export type ExportFormat = "pdf" | "png" | "newick";
type ExportColorOption = "none" | "metadata" | "credibility";
export type ExportOptions = {
  colorOption: ExportColorOption;
  branchWidthByTips: boolean;
};

export const PAGE = {
  width: 1224,
  height: 792,
  margin: { top: 60, bottom: 40, left: 80, right: 80 },
  padding: 10,
  title: "Maximum Clade Credibility Tree",
};

export const FONT_FAMILY = "MDSystem";

export const PDF_FONTS: Array<[path: string, family: string, weight: string]> = [
  ["/assets/fonts/roboto/roboto-bold.ttf", "Roboto", "700"],
  ["/assets/fonts/roboto/roboto-medium.ttf", "Roboto", "500"],
  ["/assets/fonts/MDSystemStandard/MDSystem-Bold.ttf", FONT_FAMILY, "700"],
  ["/assets/fonts/MDSystemStandard/MDSystem-Medium.ttf", FONT_FAMILY, "500"],
  ["/assets/fonts/MDSystemStandard/MDSystem-Regular.ttf", FONT_FAMILY, "400"],
];

export const LAYOUT = {
  columnGap: 40,
  side: {
    legendGap: 40,
  },
  zoomed: {
    spans: { side: 2, tree: 2, zoom: 3 },
    rightTrim: 80,
  },

  unzoomed: {
    gridColumns: 12,
    spans: { side: 5, tree: 7 },
  },

  bottomChart: {
    height: 80,
    gap: 36,
    plotOffsetY: -PAGE.padding * 2,
    separatorOffsetY: -PAGE.padding * 3,
    separatorColor: "rgb(220,220,220)",
    title: "Selected Node Time Distribution\nand KDE Median",
    titleLineGap: 4,
  },
};

const LEGEND = {
  fontSize: 14,
  headingHeight: 30,
  lineHeight: 22,
  swatch: 12,
  swatchGap: 8,
  columnGap: 20,
  swatchYShift: 2,
};


export function computePageLayout(input: { hasSelection: boolean; hasLegend: boolean; zoomed: boolean }): PageLayout {
  const { hasSelection, hasLegend, zoomed } = input;
  const { margin, padding } = PAGE;
  const { columnGap } = LAYOUT;

  // --- printable area ---
  const area: Rect = {
    x: margin.left,
    y: margin.top + padding * 2,
    width: PAGE.width - margin.left - margin.right,
    height: PAGE.height - margin.top - margin.bottom - padding * 2,
  };

  const chartHeight = hasSelection ? LAYOUT.bottomChart.height : 0;
  const chartGap = hasSelection ? LAYOUT.bottomChart.gap : 0;
  const bodyHeight = area.height - chartHeight - chartGap;
  const chartTop = area.y + bodyHeight + chartGap;

  // --- horizontal:  side | tree | zoom  ---
  const hasSide = hasSelection || hasLegend;

  let sideWidth = 0;
  let treeWidth: number;
  let zoomWidth = 0;
  let groupX = area.x;

  if (zoomed) {
    const { spans } = LAYOUT.zoomed;
    const active = [hasSide ? spans.side : 0, spans.tree, spans.zoom];
    const gaps = active.filter(s => s > 0).length - 1;
    const unit = (area.width - gaps * columnGap) / active.reduce((a, b) => a + b, 0);
    [sideWidth, treeWidth, zoomWidth] = active.map(s => s * unit);
  } else {
    const { gridColumns, spans } = LAYOUT.unzoomed;
    const unit = (area.width - columnGap) / gridColumns;
    sideWidth = hasSide ? spans.side * unit : 0;
    treeWidth = spans.tree * unit;
    if (!hasSide) groupX = area.x + (area.width - treeWidth) / 2;
  }
  const sideGap = sideWidth > 0 ? columnGap : 0;

  const side: Rect = { x: groupX, y: area.y, width: sideWidth, height: bodyHeight };

  const tree: Rect = {
    x: groupX + sideWidth + sideGap,
    y: area.y,
    width: treeWidth,
    height: bodyHeight,
  };

  const zoom: Rect | null = zoomed
    ? {
      x: tree.x + tree.width + columnGap,
      y: area.y,
      width: zoomWidth - LAYOUT.zoomed.rightTrim,
      height: bodyHeight,
    }
    : null;

  // --- bottom charts ---
  let charts: PageLayout["charts"] = null;
  if (hasSelection) {
    const plotY = chartTop + LAYOUT.bottomChart.plotOffsetY;
    charts = {
      tree: { x: tree.x, y: plotY, width: tree.width, height: chartHeight },
      zoom: zoom ? { x: zoom.x, y: plotY, width: zoom.width, height: chartHeight } : null,
      labelY: chartTop,
      separatorY: area.y + bodyHeight + chartGap / 2 + LAYOUT.bottomChart.separatorOffsetY,
    };
  }

  return { area, tree, zoom, side, charts };
}

export function layoutLegend(canvas: PdfCanvas, spec: LegendSpec, maxWidth: number): LegendLayout {
  canvas.setFont(FONT_FAMILY, "400");
  canvas.setFontSize(LEGEND.fontSize);

  const widestLabel = Math.max(...spec.items.map(item => canvas.getTextWidth(item.label)), 0);
  const columnWidth = LEGEND.swatch + LEGEND.swatchGap + widestLabel + LEGEND.columnGap;
  const maxColumns = Math.max(1, Math.floor((maxWidth + LEGEND.columnGap) / columnWidth));
  const rowsPerColumn = Math.ceil(spec.items.length / maxColumns);
  const columns = Math.ceil(spec.items.length / rowsPerColumn);

  return {
    ...spec,
    columnWidth,
    rowsPerColumn,
    width: columns * columnWidth - LEGEND.columnGap,
    height: LEGEND.headingHeight + rowsPerColumn * LEGEND.lineHeight,
  };
}

export function drawLegend({ canvas, ctx }: Pdf, legend: LegendLayout, x: number, y: number): void {
  ctx.save();
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#000";

  canvas.setFont(FONT_FAMILY, "700");
  canvas.setFontSize(PDF_FONT_SIZE.h3);
  ctx.fillText(legend.heading, x, y + PDF_FONT_SIZE.h3);

  canvas.setFont(FONT_FAMILY, "400");
  canvas.setFontSize(LEGEND.fontSize);
  legend.items.forEach((item, i) => {
    const column = Math.floor(i / legend.rowsPerColumn);
    const row = i % legend.rowsPerColumn;
    const colX = x + column * legend.columnWidth;
    const baseline = y + LEGEND.headingHeight + row * LEGEND.lineHeight + LEGEND.fontSize;

    ctx.fillStyle = item.color;
    ctx.fillRect(colX, baseline - LEGEND.swatch + LEGEND.swatchYShift, LEGEND.swatch, LEGEND.swatch);
    ctx.fillStyle = "#000";
    ctx.fillText(item.label, colX + LEGEND.swatch + LEGEND.swatchGap, baseline);
  });
  ctx.restore();
}

export function drawFrom(ctx: CanvasCtx, x: number, y: number, draw: () => void): void {
  ctx.save();
  ctx.translate(x, y);
  draw();
  ctx.restore();
}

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
    // "color by metadata" only makes sense if metadata is loaded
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
