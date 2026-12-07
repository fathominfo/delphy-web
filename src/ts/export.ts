import { Context2d } from "jspdf";
import { MccTree } from "./pythia/delphy_api";
import { MccRef } from "./pythia/mccref";
import { Pythia } from "./pythia/pythia";
import { SharedState } from "./sharedstate";
import { ColorOption, DisplayNode, getDenseTimelineIndices, getNodeColor, getTimestampString, HI_CONFIDENCE_COLOR, LOW_CONFIDENCE_COLOR } from "./ui/common";
import { MccConfig } from "./ui/mccconfig";
import { MccTreeCanvas } from "./ui/mcctreecanvas";
import { PdfCanvas } from "./util/pdfcanvas";
import { toFullDateString } from "./pythia/dates";
import { DistributionSeries, TimeDistributionCanvas } from "./ui/timedistributioncanvas";

type CanvasCtx = Context2d | CanvasRenderingContext2D;

type ExportFormat = "pdf" | "png";

type ExportColorOption = "none" | "metadata" | "credibility";

type ExportOptions = {
  colorOption: ExportColorOption,
  branchWidthByTips: boolean
}

type LegendBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
}

const PDF_FONT_SIZE = {
  h1: 24,
  h2: 20,
  h3: 18,
  h4: 16,
  body: 14,
  small: 12
};

const PDF_DIMENSIONS = {
  width: 1200,
  height: 800,
  margin: {
    top: 60,
    bottom: 20,
    left: 40,
    right: 40
  },
  padding: 10
};

const PNG_SCALE = 3;
const FONT_FAMILY = "MDSystem";

// Layout of the "selected nodes" page
const SELECTED_PAGE = {
  middleColumnGap: 50,
  rightColumnGap: 300,
  distributionChart: { width: 280, height: 90 },
  prevalenceChartMaxWidth: 250,
};

const PDF_FONTS: ReadonlyArray<[path: string, family: string, weight: string]> = [
  ['/assets/fonts/roboto/roboto-bold.ttf', 'Roboto', '700'],
  ['/assets/fonts/roboto/roboto-medium.ttf', 'Roboto', '500'],
  ['/assets/fonts/MDSystemStandard/MDSystem-Bold.ttf', FONT_FAMILY, '700'],
  ['/assets/fonts/MDSystemStandard/MDSystem-Medium.ttf', FONT_FAMILY, '500'],
  ['/assets/fonts/MDSystemStandard/MDSystem-Regular.ttf', FONT_FAMILY, '400'],
];

function measureCtxText(ctx: CanvasCtx, text: string): number {
  return (ctx.measureText(text) as unknown as { width: number }).width;
}

export function setupDownload(sharedState: SharedState) {
  const downloadBtn = document.querySelector(".nav-download-button") as HTMLButtonElement;
  const downloadMenu = document.querySelector(".mcc-download-menu") as HTMLDivElement;
  const form = document.querySelector("#mcc-download-form") as HTMLFormElement;
  const submitBtn = form.querySelector('[type="submit"]') as HTMLButtonElement | null;

  downloadBtn.addEventListener("click", () => {
    const hasMetadata = !!sharedState.mccConfig.metadataField;
    const metadataRadio = downloadMenu.querySelector("#metadata-radio") as HTMLInputElement;
    metadataRadio.disabled = !hasMetadata;
    metadataRadio.parentElement?.classList.toggle("disabled", !hasMetadata);
    if (!hasMetadata) metadataRadio.checked = false;
    downloadMenu.classList.toggle("expanded");
  });

  document.addEventListener("click", (event) => {
    if (!downloadMenu.classList.contains("expanded")) return;
    const target = event.target as Node;
    if (downloadMenu.contains(target) || downloadBtn.contains(target)) return;
    downloadMenu.classList.remove("expanded");
  });

  let exporting = false;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (exporting) return;

    const formData = new FormData(form);
    const format: ExportFormat = formData.get("export-format") === "pdf" ? "pdf" : "png";
    const colorInput = formData.get("branch-color");
    const options: ExportOptions = {
      colorOption: colorInput === "metadata" || colorInput === "credibility" ? colorInput : "none",
      branchWidthByTips: formData.has("branch-width")
    };

    exporting = true;
    if (submitBtn) submitBtn.disabled = true;
    try {
      await new MccExporter(options).export(format, sharedState);
    } catch (err) {
      console.error("Export failed", err);
    } finally {
      exporting = false;
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

// ----- Exporter ---------------------------------------------------------------

export class MccExporter {
  private canvas: PdfCanvas | null = null;
  private mccRef!: MccRef;
  private mcc!: MccTree;
  private mccConfig!: MccConfig;
  private pythia!: Pythia;
  private readonly options: ExportOptions;
  private selectedNodes: number[] = [];
  private mrcaIndex: number | null = null;

  constructor(options: ExportOptions) {
    this.options = options;
  }

  async export(format: ExportFormat, sharedState: SharedState): Promise<void> {
    this.pythia = sharedState.pythia;
    this.mccConfig = sharedState.mccConfig;
    this.selectedNodes = sharedState.nodeList;
    this.mrcaIndex = sharedState.mrcaOfNodes;
    this.mccRef = this.pythia.getMcc();
    this.mcc = this.mccRef.getMcc();

    const webMccColorOption = this.mccConfig.colorOption;
    this.mccConfig.colorOption = this.resolveColorOption();

    try {
      if (format === "pdf") {
        await this.exportPDF();
      } else {
        this.exportPNG();
      }
    } finally {
      this.mccConfig.colorOption = webMccColorOption;
      this.mccRef.release();
    }
  }

  private get isZoomed(): boolean {
    const { verticalZoom, horizontalZoom } = this.mccConfig;
    return verticalZoom > 1 || horizontalZoom > 1;
  }

  /** The MRCA node index, or null if there isn't a valid one (0 is a valid index). */
  private get validMrcaIndex(): number | null {
    return this.mrcaIndex !== null && this.mrcaIndex >= 0 ? this.mrcaIndex : null;
  }

  private resolveColorOption(): ColorOption {
    switch (this.options.colorOption) {
    case "metadata": return ColorOption.metadata;
    case "credibility": return ColorOption.confidence;
    default: return ColorOption.none;
    }
  }

  // ----- PNG --------------------------------------------------------------

  private renderTreeToPNG(
    zoom: boolean,
    width: number,
    height: number,
    scale: number
  ): { canvas: HTMLCanvasElement; tree: MccTreeCanvas } {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    const tree = new MccTreeCanvas(canvas, ctx);
    canvas.width = width * scale;
    canvas.height = height * scale;
    tree.width = width;
    tree.height = height;
    ctx.scale(scale, scale);
    this.drawTree(tree, zoom);
    return { canvas, tree };
  }

  private exportPNG(): void {
    const { width, height, margin, padding } = PDF_DIMENSIONS;
    const scale = PNG_SCALE;
    const halfWidth = width / 2;

    const { canvas: mccTreeCanvas, tree } = this.renderTreeToPNG(false, halfWidth, height, scale);

    const outCanvas = document.createElement('canvas');
    outCanvas.width = width * scale;
    outCanvas.height = height * scale;
    const outCtx = outCanvas.getContext('2d') as CanvasRenderingContext2D;
    outCtx.fillStyle = '#fff';
    outCtx.fillRect(0, 0, outCanvas.width, outCanvas.height);
    outCtx.drawImage(mccTreeCanvas, margin.left * scale, margin.top * scale);

    if (this.isZoomed) {
      const { canvas: zoomedCanvas } = this.renderTreeToPNG(true, halfWidth, height, scale);
      outCtx.drawImage(zoomedCanvas, (margin.left + halfWidth + padding) * scale, margin.top * scale);
    } else {
      const legendBounds: LegendBounds = {
        x: margin.left + halfWidth + padding,
        y: margin.top,
        width: halfWidth - margin.left - margin.right - padding,
        height: height - margin.top - margin.bottom,
      };
      outCtx.save();
      outCtx.scale(scale, scale);
      this.drawLegend(outCtx, this.legendColors(tree), legendBounds);
      outCtx.restore();
    }

    this.downloadDataUrl(outCanvas.toDataURL('image/png'), `delphy-${getTimestampString()}.png`);
  }

  private downloadDataUrl(href: string, filename: string): void {
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => a.remove(), 10000);
  }

  // ----- legend (shared by PNG and PDF) ---------------------------------------

  private drawCredibilityLegend(ctx: CanvasCtx, bounds: LegendBounds) {
    const boxW = 20, boxH = 10;
    const x = bounds.x + bounds.width / 2 - boxW * 4;
    const y = bounds.y + bounds.height / 2 - boxH * 4;
    const threshold = 100 * this.mccConfig.confidenceThreshold;

    ctx.fillStyle = "#000";
    ctx.fillText("Credibility", x, y - 30);

    ctx.fillStyle = LOW_CONFIDENCE_COLOR;
    ctx.fillRect(x, y, boxW, boxH);
    ctx.fillStyle = "#000";
    ctx.fillText(`Under ${threshold}%`, x + boxW * 1.5, y + boxH);

    ctx.fillStyle = HI_CONFIDENCE_COLOR;
    ctx.fillRect(x, y + boxH * 2, boxW, boxH);
    ctx.fillStyle = "#000";
    ctx.fillText(`Over ${threshold}%`, x + boxW * 1.5, y + boxH + boxH * 2);
  }

  private drawMetadataLegend(lineHeight: number, entries: Map<string, string>, bounds: LegendBounds, ctx: CanvasCtx) {
    const labels = [...entries.keys()];
    const boxSize = lineHeight / 3;
    const textOffset = boxSize * 2;

    const longestLabelWidth = labels.reduce((max, l) => Math.max(max, measureCtxText(ctx, l)), 0) * 0.7;
    const columnWidth = textOffset + longestLabelWidth;

    const rowsPerColumn = Math.max(1, Math.floor(bounds.height / lineHeight));
    const columns = Math.ceil(labels.length / rowsPerColumn);
    const visibleRows = Math.min(labels.length, rowsPerColumn);

    const legendWidth = columns * columnWidth;
    const legendHeight = visibleRows * lineHeight;

    // center the legend inside the bounds
    const left = bounds.x + Math.max(0, (bounds.width - legendWidth) / 2);
    const top = bounds.y + Math.max(0, (bounds.height - legendHeight) / 2);

    ctx.textAlign = 'left';

    labels.forEach((label, i) => {
      const column = Math.floor(i / rowsPerColumn);
      const row = i % rowsPerColumn;
      const baselineY = top + row * lineHeight + lineHeight * 0.35;
      const colX = left + column * columnWidth;

      ctx.fillStyle = entries.get(label)!;
      ctx.fillRect(colX, baselineY - boxSize, boxSize, boxSize);
      ctx.fillText(label, colX + textOffset, baselineY);
    });
  }

  private setLegendFont(ctx: CanvasCtx, fontSize: number): void {
    if (this.canvas) {
      this.canvas.setFont(FONT_FAMILY, "400");
      this.canvas.setFontSize(fontSize);
    } else {
      (ctx as CanvasRenderingContext2D).font = `400 ${fontSize}px ${FONT_FAMILY}, sans-serif`;
    }
  }

  private drawLegend(
    ctx: CanvasCtx,
    entries: Map<string, string> | null, // label -> color
    bounds: LegendBounds
  ): void {
    const fontSize = 18, lineHeight = 20;
    ctx.save();
    this.setLegendFont(ctx, fontSize);

    if (this.mccConfig.colorOption === ColorOption.confidence) {
      this.drawCredibilityLegend(ctx, bounds);
    } else if (entries && this.mccConfig.colorOption === ColorOption.metadata) {
      this.drawMetadataLegend(lineHeight, entries, bounds, ctx);
    }
    ctx.restore();
  }

  private legendColors(tree: MccTreeCanvas): Map<string, string> | null {
    return this.mccConfig.metadataField === null ? null : tree.getLegendColors();
  }

  // ------- MCC helpers ------------------------------------

  private drawTree(
    treeCanvas: MccTreeCanvas,
    zoom: boolean,
    pdfCanvas: PdfCanvas | null = null
  ): void {
    const { mccRef, mccConfig, mcc, pythia } = this;

    const conf = mccRef.getNodeConfidence();
    if (!this.options.branchWidthByTips) {
      treeCanvas.uniformBranchWidth = true;
    }
    if (zoom) {
      const { verticalZoom, zoomCenterX, zoomCenterY, horizontalZoom } = mccConfig;
      treeCanvas.setZoom(verticalZoom, zoomCenterY, horizontalZoom, zoomCenterX);
    }
    treeCanvas.setConfig(mccConfig);
    mccConfig.updateInnerNodeMetadata(mcc);

    treeCanvas.setTipLabelsType(mccConfig.colorOption);
    treeCanvas.positionTreeNodes(mcc, conf, pythia?.getAbsoluteMccIndex());
    treeCanvas.setColors(mcc);

    const rootIndex = mcc.getRootIndex();
    const minDate = mcc.getTimeOf(rootIndex);
    const maxDate = pythia.maxDate;
    const timelineIndices = getDenseTimelineIndices(minDate, maxDate);
    if (pdfCanvas) {
      if (zoom) {
        const ctx = pdfCanvas.getContext();
        ctx.beginPath();
        ctx.rect(0, 0, treeCanvas.width * 1.5, treeCanvas.height);
        ctx.clip();
      }
      treeCanvas.draw(minDate, maxDate, timelineIndices, pdfCanvas);
    } else {
      treeCanvas.draw(minDate, maxDate, timelineIndices);
    }
  }

  private drawNodeOnTree(treeCanvas: MccTreeCanvas, ctx: CanvasCtx, nodeIndex: number, color: string, mrca = false) {
    const x = treeCanvas.getZoomX(this.mcc.getTimeOf(nodeIndex)),
      y = treeCanvas.getZoomY(nodeIndex);
    const radius = mrca ? 2.5 : 4;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2, false);
    ctx.fillStyle = mrca ? color : "rgb(255,255,255)";
    ctx.fill();
    ctx.stroke();
  }

  /** marks the selected nodes and MRCA on a tree */
  private drawSelectionMarkers(treeCanvas: MccTreeCanvas, ctx: CanvasCtx): void {
    const displayNodes = [DisplayNode.node1, DisplayNode.node2];
    this.selectedNodes.slice(0, displayNodes.length).forEach((nodeIndex, i) => {
      this.drawNodeOnTree(treeCanvas, ctx, nodeIndex, getNodeColor(displayNodes[i]));
    });

    const mrca = this.validMrcaIndex;
    if (mrca !== null) {
      this.drawNodeOnTree(treeCanvas, ctx, mrca, getNodeColor(DisplayNode.mrca), true);
    }
  }

  private drawSingleNodeInfo(
    canvas: PdfCanvas,
    ctx: CanvasCtx,
    tree: MccTreeCanvas,
    tips: number[],
    whichNode: 0 | 1 | 2,
    confidence: number
  ) {
    const displayNodes = [DisplayNode.node1, DisplayNode.node2, DisplayNode.mrca];
    const labels = ["Node A", "Node B", "MRCA"];

    ctx.fillStyle = getNodeColor(displayNodes[whichNode]);
    canvas.setFontSize(PDF_FONT_SIZE.h2);
    canvas.setFont(FONT_FAMILY, "700");
    ctx.fillText(`${labels[whichNode]}   `, 0, 0);
    ctx.translate(0, PDF_FONT_SIZE.h2);

    canvas.setFontSize(PDF_FONT_SIZE.h4);
    const tipInfo = tips.length === 1
      ? `Tip ${tree.getTipId(tips[0])}`
      : `${tips.length} tips, `;
    const tipInfoW = canvas.getTextWidth(tipInfo);
    ctx.fillText(tipInfo, 0, 0);

    if (tips.length > 1) {
      canvas.setFont(FONT_FAMILY, "500");
      ctx.fillText(`monophyletic in ${(confidence * 100).toFixed(2)}% of base trees.`, tipInfoW, 0);
    }
    ctx.translate(0, PDF_FONT_SIZE.h2);
  }

  private drawTimeDistribution(
    canvas: PdfCanvas,
    ctx: CanvasCtx,
    series: DistributionSeries[],
    minDate: number,
    maxDate: number,
    x: number, y: number, w: number, h: number
  ) {
    ctx.save();
    ctx.translate(x, y);

    const timeDistCanvas = new TimeDistributionCanvas(series, minDate, maxDate, canvas, null);
    timeDistCanvas.setFixedSize(w, h);

    canvas.setFont(FONT_FAMILY, "400");
    canvas.setFontSize(PDF_FONT_SIZE.small);
    timeDistCanvas.drawPdf();
    ctx.restore();
  }

  private renderDomCanvasOnPdf(canvasID: string, canvas: PdfCanvas, x: number, y: number, maxWidth = SELECTED_PAGE.prevalenceChartMaxWidth)
    : { w: number, h: number } {
    const htmlCanvas = document.querySelector(`#${canvasID}`) as HTMLCanvasElement | null;
    if (!htmlCanvas) return { w: 0, h: 0 };
    return canvas.addCanvasImage(htmlCanvas, x, y, maxWidth);
  }

  private drawMiniMCCSelection(
    canvas: PdfCanvas,
    ctx: Context2d,
    miniTreeMap: MccTreeCanvas,
    zoomedTreeCanvas: MccTreeCanvas
  ): void {
    const { margin, padding } = PDF_DIMENSIONS;

    const bbox = zoomedTreeCanvas.getZoomBoundsNormalized();
    const miniArea = miniTreeMap.getTreeArea();

    const MIN_BOX = 1;
    const rw = Math.max(MIN_BOX, bbox.width * miniArea.width);
    const rh = Math.max(MIN_BOX, bbox.height * miniArea.height);
    const rx = Math.min(miniArea.x + bbox.x * miniArea.width, miniArea.x + miniArea.width - rw);
    const ry = Math.min(miniArea.y + bbox.y * miniArea.height, miniArea.y + miniArea.height - rh);

    // fade the mini tree, then draw the selected area at full alpha on top
    canvas.fillRectWithAlpha(margin.left, margin.top + padding, miniTreeMap.width, miniTreeMap.height, [255, 255, 255], 0.7);

    ctx.save();
    ctx.translate(margin.left, margin.top + padding);

    ctx.save();
    ctx.beginPath();
    ctx.rect(rx, ry, rw, rh);
    ctx.clip();
    this.drawTree(miniTreeMap, false, canvas);
    ctx.restore();

    ctx.strokeStyle = '#62a6ee';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.restore();
  }

  // ----- PAGES --------------------------------------------------------------

  private drawMCCPage(canvas: PdfCanvas, ctx: Context2d, drawingWidth: number, drawingHeight: number): void {
    const { margin, padding } = PDF_DIMENSIONS;

    const treeCanvas = new MccTreeCanvas(canvas, ctx);
    ctx.save();
    ctx.translate(margin.left, margin.top);
    canvas.drawTitle('Maximum Clade Credibility Tree');
    ctx.translate(0, padding);

    treeCanvas.width = drawingWidth / 2;
    treeCanvas.height = drawingHeight;
    this.drawTree(treeCanvas, false, canvas);

    const bounds: LegendBounds = {
      x: treeCanvas.width + padding,
      y: 0,
      width: drawingWidth / 2 - padding,
      height: drawingHeight,
    };

    this.drawLegend(ctx, this.legendColors(treeCanvas), bounds);
    ctx.restore();
  }

  private drawMCCZoomPage(canvas: PdfCanvas, ctx: Context2d, drawingWidth: number, drawingHeight: number): void {
    const { margin, padding } = PDF_DIMENSIONS;

    // -------- mini tree ------------------------
    const miniTreeMap = new MccTreeCanvas(canvas, ctx);
    miniTreeMap.width = drawingWidth / 5;
    miniTreeMap.height = drawingHeight / 2;

    ctx.save();
    ctx.translate(margin.left, margin.top);
    canvas.drawTitle('MCC Tree (selected area)');
    ctx.translate(0, padding);
    this.drawTree(miniTreeMap, false, canvas);
    ctx.restore();

    // ------ zoom area ------------------------
    const zoomedTreeCanvas = new MccTreeCanvas(canvas, ctx);
    zoomedTreeCanvas.width = drawingWidth / 3;
    zoomedTreeCanvas.height = drawingHeight;

    ctx.save();
    ctx.translate(margin.left + miniTreeMap.width + padding * 2, margin.top);
    ctx.translate(0, padding);
    this.drawTree(zoomedTreeCanvas, true, canvas);
    this.drawSelectionMarkers(zoomedTreeCanvas, ctx);
    ctx.restore();

    // --------- selection box on mini tree ------------
    this.drawMiniMCCSelection(canvas, ctx, miniTreeMap, zoomedTreeCanvas);

    const bounds: LegendBounds = {
      x: miniTreeMap.width + zoomedTreeCanvas.width + padding * 3,
      y: margin.top,
      width: drawingWidth + padding - (miniTreeMap.width + zoomedTreeCanvas.width),
      height: drawingHeight,
    };
    this.drawLegend(ctx, this.legendColors(zoomedTreeCanvas), bounds);
  }

  private drawSelectedNodePage(canvas: PdfCanvas, ctx: Context2d, drawingWidth: number, drawingHeight: number) {
    const { margin, height, padding } = PDF_DIMENSIONS;
    const { pythia, selectedNodes } = this;
    const mrca = this.validMrcaIndex;

    // ----- left: tree with the selected nodes marked ----------------
    const treeCanvas = new MccTreeCanvas(canvas, ctx);
    treeCanvas.width = drawingWidth / 3;
    treeCanvas.height = drawingHeight;

    ctx.save();
    ctx.translate(margin.left, margin.top);
    canvas.drawTitle("Selected Nodes");
    ctx.translate(0, padding);
    this.drawTree(treeCanvas, false, canvas);
    this.drawSelectionMarkers(treeCanvas, ctx);
    ctx.restore();

    const mcc = this.mccRef.getMcc();
    const rootIndex = mcc.getRootIndex();
    const minDate = mcc.getTimeOf(rootIndex);
    const maxDate = pythia.maxDate;
    const getTimes = (nodeIndex: number): number[] => pythia.getNodeTimeDistribution(nodeIndex, mcc);

    // ----- right column: time distributions ----------------------
    const series = [new DistributionSeries("Root", getTimes(rootIndex), "root", "rgba(80,80,80,1)")];
    if (mrca !== null) {
      series.push(new DistributionSeries("MRCA", getTimes(mrca), "mrca", getNodeColor(DisplayNode.mrca)));
    }
    const nodeSeries: Array<[label: string, id: string, display: DisplayNode]> = [
      ["Node A", "node-a", DisplayNode.node1],
      ["Node B", "node-b", DisplayNode.node2],
    ];
    selectedNodes.slice(0, nodeSeries.length).forEach((nodeIndex, i) => {
      const [label, id, display] = nodeSeries[i];
      series.push(new DistributionSeries(label, getTimes(nodeIndex), id, getNodeColor(display)));
    });

    if (series.length > 1) {
      const rightX = margin.left + treeCanvas.width + SELECTED_PAGE.rightColumnGap + padding * 3;
      const { width: chartW, height: chartH } = SELECTED_PAGE.distributionChart;
      this.drawTimeDistribution(canvas, ctx, series, minDate, maxDate, rightX, margin.top + padding, chartW, chartH);
    }

    // ----- middle column: node layout chart + per-node info ----------
    const middleColumnX = treeCanvas.width + SELECTED_PAGE.middleColumnGap + margin.left;
    const nodeConfidence = this.mccRef.getNodeConfidence();

    ctx.save();
    const { h } = this.renderDomCanvasOnPdf("lineages--node-layout--chart-canvas", canvas, middleColumnX, margin.top + padding);
    ctx.translate(middleColumnX, margin.top + padding);
    ctx.translate(0, h + padding * 2);

    if (mrca !== null) {
      this.drawSingleNodeInfo(canvas, ctx, treeCanvas, pythia.getMccNodeTips(mrca), 2, nodeConfidence[mrca]);
      ctx.translate(0, padding);
    }
    selectedNodes.slice(0, 2).forEach((nodeIndex, i) => {
      this.drawSingleNodeInfo(canvas, ctx, treeCanvas, pythia.getMccNodeTips(nodeIndex), i as 0 | 1, nodeConfidence[nodeIndex]);
      ctx.translate(0, padding);
    });
    ctx.restore();

    // ----- middle column, bottom: prevalence chart -------------------
    const bottomSectionY = height - margin.bottom - (height - margin.top - margin.bottom) / 4 - padding;
    ctx.save();
    ctx.translate(middleColumnX, bottomSectionY);
    canvas.drawTitle("Mean lineage prevalence over time", 0, 0, PDF_FONT_SIZE.h2);

    const { w: prevalenceW, h: prevalenceH } =
      this.renderDomCanvasOnPdf("lineages--prevalence--chart", canvas, middleColumnX, bottomSectionY + padding * 2);

    // date labels under the chart
    ctx.translate(0, prevalenceH + 30);
    ctx.fillStyle = "#888";
    canvas.setFont(FONT_FAMILY, "400");
    canvas.setFontSize(PDF_FONT_SIZE.small);
    const [zoomMinDate, zoomMaxDate] = treeCanvas.getZoomedDateRange();
    ctx.fillText(toFullDateString(zoomMinDate), 0, 0); //TODO: start date seems to be different from web, why?
    const maxDateStr = toFullDateString(zoomMaxDate).trim();
    const labelW = measureCtxText(ctx, maxDateStr);
    ctx.fillText(maxDateStr, prevalenceW - labelW / 2, 0);

    // prevalence % labels
    ctx.translate(prevalenceW + 4, -prevalenceH);
    ctx.fillText("100%", 0, -PDF_FONT_SIZE.small / 2);
    ctx.translate(0, prevalenceH / 2);
    ctx.fillText("50%", 0, -PDF_FONT_SIZE.small / 2);
    ctx.restore();
  }

  private async exportPDF(): Promise<void> {
    const { width, height, margin, padding } = PDF_DIMENSIONS;
    const canvas = new PdfCanvas(width, height, 'landscape');
    this.canvas = canvas;
    const ctx = canvas.getContext();

    try {
      // jspdf does not support .otf files, so we have these home made .ttf conversions
      await Promise.all(PDF_FONTS.map(([path, family, weight]) => canvas.addFont(path, family, weight)));

      const drawingWidth = width - margin.left - margin.right;
      const drawingHeight = height - margin.top - margin.bottom - padding;

      this.drawMCCPage(canvas, ctx, drawingWidth, drawingHeight);

      if (this.isZoomed) {
        canvas.addPage();
        this.drawMCCZoomPage(canvas, ctx, drawingWidth, drawingHeight);
      }

      if (this.selectedNodes.length > 0) {
        canvas.addPage();
        this.drawSelectedNodePage(canvas, ctx, drawingWidth, drawingHeight);
      }
      canvas.save(`delphy-${getTimestampString()}.pdf`);
    } finally {
      this.canvas = null;
    }
  }
}