import { Context2d } from "jspdf";
import { MccTree } from "./pythia/delphy_api";
import { MccRef } from "./pythia/mccref";
import { Pythia } from "./pythia/pythia";
import { SharedState } from "./sharedstate";
import { ColorOption, DisplayNode, getDenseTimelineIndices, getNodeColor, getTimestampString, HI_CONFIDENCE_COLOR, LOW_CONFIDENCE_COLOR } from "./ui/common";
import { MccConfig } from "./ui/mccconfig";
import { MccTreeCanvas, NodeHighlight } from "./ui/mcctreecanvas";
import { PdfCanvas } from "./util/pdfcanvas";
import { toFullDateString } from "./pythia/dates";
import { DistributionSeries, TimeDistributionCanvas, margin as timeDistMargin } from "./ui/timedistributioncanvas";
import { TimeDistribution } from "./ui/timedistribution";

type CanvasCtx = Context2d | CanvasRenderingContext2D;

type ExportFormat = "pdf" | "png" | "newick";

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

export const PDF_FONT_SIZE = {
  h1: 24,
  h2: 20,
  h3: 18,
  body: 16,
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

const PNG_DIMENSIONS = {
  width: 800,
  height: 1200,
  margin: {
    top: 20,
    bottom: 20,
    left: 20,
    right: 20
  }
};

const PNG_SCALE = 3;
const FONT_FAMILY = "MDSystem";

const SELECTED_PAGE = {
  distributionChart: { width: 700, height: 80 },
  separatorColor: "rgb(220,220,220)",
  chartTitle: "Time distribution and KDE median of selected nodes",
  infoLineHeight: PDF_FONT_SIZE.body + 6,
  infoLines: 3, // KDE date, tips, metadata
  debugAlignment: false
};

const NODE_LABELS = ["Node A", "Node B", "MRCA"] as const;
const NODE_DISPLAY = [DisplayNode.node1, DisplayNode.node2, DisplayNode.mrca] as const;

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
  const submitBtn = form.querySelector('[type="submit"]') as HTMLButtonElement;
  const newickInput = form.querySelector("#export-newick-radio") as HTMLInputElement;
  const colorBranches = form.querySelector("#color-branches") as HTMLFieldSetElement;
  const branchWidthInput = form.querySelector("#branch-stroke-width") as HTMLInputElement;

  const setBranchOptionsDisabled = (disabled: boolean) => {
    // color radios and their labels
    colorBranches.querySelectorAll("input").forEach(el => { el.disabled = disabled; });
    colorBranches.querySelectorAll("label").forEach(el => {
      el.classList.toggle("disabled", disabled);
    });

    branchWidthInput.disabled = disabled;
    const wrapper = branchWidthInput.closest(".export-options-checkbox");
    wrapper?.classList.toggle("disabled", disabled);
    wrapper?.querySelectorAll("label").forEach(el => {
      el.classList.toggle("disabled", disabled);
    });
  };

  const syncBranchOptions = () => setBranchOptionsDisabled(newickInput.checked);

  downloadBtn.addEventListener("click", () => {
    const hasMetadata = !!sharedState.mccConfig.metadataField;
    const metadataRadio = downloadMenu.querySelector("#metadata-radio") as HTMLInputElement;
    metadataRadio.disabled = !hasMetadata;
    metadataRadio.parentElement?.classList.toggle("disabled", !hasMetadata);
    if (!hasMetadata) metadataRadio.checked = false;
    downloadBtn.classList.toggle("active");
    downloadMenu.classList.toggle("expanded");
  });

  document.addEventListener("click", (event) => {
    if (!downloadMenu.classList.contains("expanded")) return;
    const target = event.target as Node;
    if (downloadMenu.contains(target) || downloadBtn.contains(target)) return;
    downloadMenu.classList.remove("expanded");
    downloadBtn.classList.remove("active");
  });

  form.querySelectorAll<HTMLInputElement>('input[name="export-format"]').forEach(radio => {
    radio.addEventListener("change", syncBranchOptions);
  });

  syncBranchOptions();

  let exporting = false;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (exporting) return;

    const formData = new FormData(form);
    const format: ExportFormat = (formData.get("export-format") ?? "pdf") as ExportFormat;
    const colorInput = formData.get("branch-color");
    const options: ExportOptions = {
      colorOption: colorInput === "metadata" || colorInput === "credibility" ? colorInput : "none",
      branchWidthByTips: formData.has("branch-width")
    };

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

  private get mrca(): number | null {
    return this.mrcaIndex !== null && this.mrcaIndex >= 0 ? this.mrcaIndex : null;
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
      if (format === "newick") {
        const mccTree = this.mcc;
        const innerNodesDefinedAsMrcasOfTips = false;
        const outBuffer = mccTree.exportToNewick(innerNodesDefinedAsMrcasOfTips);
        const file = new Blob([outBuffer], { type: "application/text;charset=utf-8" }),
          a = document.createElement("a"),
          url = URL.createObjectURL(file),
          title = `delphy-${getTimestampString()}.nwk`;
        a.href = url;
        a.download = title;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => a.remove(), 10000);

      } else if (format === "pdf") {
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
    const { width, height, margin } = PNG_DIMENSIONS;
    const scale = PNG_SCALE;
    const { canvas: mccTreeCanvas } = this.renderTreeToPNG(false, width - margin.left - margin.right, height - margin.top - margin.bottom, scale);

    const outCanvas = document.createElement('canvas');
    outCanvas.width = width * scale;
    outCanvas.height = height * scale;
    const outCtx = outCanvas.getContext('2d') as CanvasRenderingContext2D;
    outCtx.fillStyle = '#fff';
    outCtx.fillRect(0, 0, outCanvas.width, outCanvas.height);
    outCtx.drawImage(mccTreeCanvas, margin.left * scale, margin.top * scale);

    outCtx.save();
    outCtx.scale(scale, scale);
    outCtx.restore();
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

  // ----- legend ---------------------------------------

  private legendColors(tree: MccTreeCanvas): Map<string, string> | null {
    return this.mccConfig.metadataField === null ? null : tree.getLegendColors();
  }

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

  private drawTree(
    treeCanvas: MccTreeCanvas,
    zoom: boolean,
    zoomPdfCanvas: PdfCanvas | null = null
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
    if (zoomPdfCanvas) {
      if (zoom) {
        const ctx = zoomPdfCanvas.getContext();
        ctx.beginPath();
        ctx.rect(0, 0, treeCanvas.width * 1.5, treeCanvas.height);
        ctx.clip();
      }
      treeCanvas.draw(minDate, maxDate, timelineIndices, zoomPdfCanvas);
    } else {
      treeCanvas.draw(minDate, maxDate, timelineIndices);
    }
  }

  private makeHighlight(tree: MccTreeCanvas, nodeIndex: number, slot: 0 | 1 | 2): NodeHighlight {
    const tips = this.pythia.getMccNodeTips(nodeIndex);
    return {
      nodeIndex,
      color: getNodeColor(NODE_DISPLAY[slot]),
      label: tips.length === 1 ? `${tree.getTipId(tips[0])}` : NODE_LABELS[slot],
      isMrca: slot === 2,
    };
  }

  private getHighlights(tree: MccTreeCanvas): NodeHighlight[] {
    const highlights: NodeHighlight[] = [];
    const mrca = this.mrca;
    if (mrca !== null) highlights.push(this.makeHighlight(tree, mrca, 2));
    this.selectedNodes.slice(0, 2).forEach((nodeIndex, i) =>
      highlights.push(this.makeHighlight(tree, nodeIndex, i as 0 | 1)));
    return highlights;
  }

  // ----- selected node info ---------------------------------------------------

  private getNodeMetadataLabel(_nodeIndex: number, _tips: number[]): string | null {
    if (this.mccConfig.metadataField === null) return null;
    return null;
  }

  /** KDE median */
  private getKdeMedianDate(nodeIndex: number): string | null {
    const times = this.pythia.getNodeTimeDistribution(nodeIndex, this.mcc);
    if (!times || times.length === 0) return null;
    const distribution = new TimeDistribution(NODE_LABELS[2], times);
    return toFullDateString(distribution.medianKDE).trim();
  }

  private drawSingleNodeInfo(
    canvas: PdfCanvas,
    ctx: CanvasCtx,
    tree: MccTreeCanvas,
    nodeIndex: number,
    whichNode: 0 | 1 | 2,
    confidence: number
  ) {
    const drawLine = (x: number, y: number, runs: Array<[text: string, bold: boolean]>): void => {
      let cx = x;
      for (const [text, bold] of runs) {
        canvas.setFont(FONT_FAMILY, bold ? "700" : "500");
        ctx.fillText(text, cx, y);
        cx += canvas.getTextWidth(text);
      }
    }
    const tips = this.pythia.getMccNodeTips(nodeIndex);
    const nodeColor = getNodeColor(NODE_DISPLAY[whichNode]);
    const lineH = SELECTED_PAGE.infoLineHeight;

    // heading
    ctx.beginPath();
    const isMrca = whichNode === 2 ? true : false;
    ctx.arc(0, PDF_FONT_SIZE.h2 / 2 - 2, 4, 0, 2 * Math.PI, isMrca);
    ctx.fillStyle = isMrca ? nodeColor : "rgb(255,255,255)";
    ctx.strokeStyle = nodeColor;
    ctx.lineWidth = 2.5;
    ctx.fill();
    ctx.stroke();

    ctx.translate(12, 0);
    ctx.fillStyle = nodeColor;
    canvas.setFontSize(PDF_FONT_SIZE.h2);
    canvas.setFont(FONT_FAMILY, "700");
    ctx.fillText(NODE_LABELS[whichNode], 0, 0);

    canvas.setFontSize(PDF_FONT_SIZE.body);
    let y = PDF_FONT_SIZE.h2 + 4;

    // tips
    if (tips.length === 1) {
      drawLine(0, y, [["Tip ", false], [`${tree.getTipId(tips[0])}`, true]]);
    } else {
      drawLine(0, y, [
        [`${tips.length}`, true], [" tips, monophyletic in ", false],
        [`${(confidence * 100).toFixed(2)}%`, true], [" of base trees", false],
      ]);
    }
    y += lineH;

    // KDE median date
    const kdeDate = this.getKdeMedianDate(nodeIndex);
    if (kdeDate) {
      drawLine(0, y, [["Time distribution median: ", false], [kdeDate, true]]);
      y += lineH;
    }

    // metadata
    const metadata = this.mccConfig.metadataField === null ? null : tree.metadataNodeValues;
    if (metadata && metadata?.length > 0) {
      const label = tips.length === 1 ? "Metadata: " : "Estimated metadata: ";
      drawLine(0, y, [[label, false], [metadata[nodeIndex] ?? "", true]]);
    }
    ctx.restore();
  }

  private drawTimeDistribution(
    canvas: PdfCanvas,
    ctx: CanvasCtx,
    series: DistributionSeries[],
    minDate: number,
    maxDate: number,
    plotX: number,
    y: number,
    plotW: number,
    h: number
  ) {
    ctx.save();
    ctx.translate(plotX - 0.5, y);

    const timeDistCanvas = new TimeDistributionCanvas(series, minDate, maxDate, canvas, null);
    timeDistCanvas.setFixedSize(plotW + timeDistMargin.right, h);

    canvas.setFont(FONT_FAMILY, "400");
    canvas.setFontSize(PDF_FONT_SIZE.small);
    timeDistCanvas.drawPdf(canvas);
    ctx.restore();
  }

  // private renderDomCanvasOnPdf(canvasID: string, canvas: PdfCanvas, x: number, y: number, maxWidth = SELECTED_PAGE.prevalenceChartMaxWidth)
  //   : { w: number, h: number } {
  //   const htmlCanvas = document.querySelector(`#${canvasID}`) as HTMLCanvasElement | null;
  //   if (!htmlCanvas) return { w: 0, h: 0 };
  //   return canvas.addCanvasImage(htmlCanvas, x, y, maxWidth);
  // }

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
    canvas.drawTitle(`Selected area ${this.selectedNodes.length > 0 ? "and nodes " : ""}of MCC tree`);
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

    const [first, second] = zoomedTreeCanvas.verticalTips;
    const tipsTooClose = first && second &&
      Math.abs(zoomedTreeCanvas.getZoomY(second.index) - zoomedTreeCanvas.getZoomY(first.index)) <= PDF_FONT_SIZE.small;
    zoomedTreeCanvas.drawTipLabels(canvas, FONT_FAMILY, this.getHighlights(zoomedTreeCanvas), !tipsTooClose);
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
    const { margin, padding } = PDF_DIMENSIONS;
    const { pythia, selectedNodes } = this;
    const mrca = this.mrca;

    const mcc = this.mccRef.getMcc();
    const rootIndex = mcc.getRootIndex();
    const minDate = mcc.getTimeOf(rootIndex);
    const maxDate = pythia.maxDate;
    const getTimes = (nodeIndex: number): number[] => pythia.getNodeTimeDistribution(nodeIndex, mcc);

    // ----- distribution series -----
    const distSeries = [new DistributionSeries("Root", getTimes(rootIndex), "root", "rgba(80,80,80,1)"),];
    if (mrca !== null) {
      distSeries.push(new DistributionSeries("MRCA", getTimes(mrca), "mrca", getNodeColor(DisplayNode.mrca)));
    }
    if (selectedNodes[0] !== undefined) {
      distSeries.push(new DistributionSeries("Node A", getTimes(selectedNodes[0]), "node-a", getNodeColor(DisplayNode.node1)));
    }
    if (selectedNodes[1] !== undefined) {
      distSeries.push(new DistributionSeries("Node B", getTimes(selectedNodes[1]), "node-b", getNodeColor(DisplayNode.node2)));
    }
    const showDistribution = distSeries.length > 1;

    const chartH = SELECTED_PAGE.distributionChart.height;
    const treeHeight = drawingHeight - chartH - padding * 3;

    // ----- left: tree with the selected nodes -----
    const treeOriginX = margin.left;
    const treeOriginY = margin.top + padding;
    const treeBottom = treeOriginY + treeHeight;

    const treeCanvas = new MccTreeCanvas(canvas, ctx);
    treeCanvas.width = SELECTED_PAGE.distributionChart.width;
    treeCanvas.height = treeHeight;

    ctx.save();
    ctx.translate(treeOriginX, treeOriginY);
    this.drawTree(treeCanvas, false, canvas);
    if (mrca !== null) treeCanvas.highlightNode(ctx, mrca, getNodeColor(DisplayNode.mrca), true);
    selectedNodes.forEach((nindex, which) => treeCanvas.highlightNode(ctx, nindex, getNodeColor(which === 0 ? DisplayNode.node1 : DisplayNode.node2), false))

    ctx.restore();

    // ----- distribution chart ----------------
    const infoX = SELECTED_PAGE.distributionChart.width + margin.left + padding * 6;

    if (showDistribution) {
      const x0 = treeCanvas.getZoomX(minDate);
      const x1 = treeCanvas.getZoomX(maxDate);

      // faint line between tree and chart
      ctx.save();
      ctx.strokeStyle = SELECTED_PAGE.separatorColor;
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      ctx.moveTo(treeOriginX, treeBottom - padding * 4);
      ctx.lineTo(treeOriginX + SELECTED_PAGE.distributionChart.width, treeBottom - padding * 4);
      ctx.stroke();
      ctx.restore();

      this.drawTimeDistribution(canvas, ctx, distSeries, minDate, maxDate,
        treeOriginX + x0, treeBottom - padding * 2, x1 - x0, chartH);

      canvas.drawTitle(SELECTED_PAGE.chartTitle, infoX, treeBottom - padding * 3, PDF_FONT_SIZE.h3);

      if (SELECTED_PAGE.debugAlignment) {
        ctx.save();
        ctx.strokeStyle = "rgb(125, 145, 140)";
        ctx.lineWidth = 0.5;
        for (const x of [treeOriginX + x0, treeOriginX + x1]) {
          ctx.beginPath();
          ctx.moveTo(x, treeOriginY);
          ctx.lineTo(x, treeBottom + chartH);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // ----- node info -----
    ctx.save();
    const nodeConfidence = this.mccRef.getNodeConfidence();
    const blockHeight = PDF_FONT_SIZE.h2 + 4 + SELECTED_PAGE.infoLineHeight * SELECTED_PAGE.infoLines;
    const blockStep = blockHeight + padding * 2; // block height + spacing
    const topGap = margin.top + padding * 2;

    canvas.drawTitle("Selected Nodes", infoX, topGap);
    const entries: Array<[index: number, which: 0 | 1 | 2]> = [];
    if (mrca !== null) entries.push([mrca, 2]);
    selectedNodes.slice(0, 2).forEach((nodeIndex, i) => entries.push([nodeIndex, i as 0 | 1]));

    entries.forEach(([index, which], row) => {
      ctx.save();
      ctx.textBaseline = "top";
      ctx.translate(infoX, topGap + (row + 1) * blockStep);
      this.drawSingleNodeInfo(canvas, ctx, treeCanvas, index, which, nodeConfidence[index]);
      ctx.restore();
    });
    ctx.restore();

    // ----- lineage prevalence chart -----
    // const bottomSectionY = height - margin.bottom - (height - margin.top - margin.bottom) / 4 - padding;
    // ctx.save();
    // ctx.translate(middleColumnX, bottomSectionY);
    // canvas.drawTitle("Mean lineage prevalence over time", 0, 0, PDF_FONT_SIZE.h2);

    // const { w: prevalenceW, h: prevalenceH } =
    //   this.renderDomCanvasOnPdf("lineages--prevalence--chart", canvas, middleColumnX, bottomSectionY + padding * 2);

    // ctx.translate(0, prevalenceH + 30);
    // ctx.fillStyle = "#888";
    // canvas.setFont(FONT_FAMILY, "400");
    // canvas.setFontSize(PDF_FONT_SIZE.small);
    // const [zoomMinDate, zoomMaxDate] = treeCanvas.getZoomedDateRange();
    // ctx.fillText(toFullDateString(zoomMinDate), 0, 0);
    // const maxDateStr = toFullDateString(zoomMaxDate).trim();
    // const labelW = measureCtxText(ctx, maxDateStr);
    // ctx.fillText(maxDateStr, prevalenceW - labelW / 2, 0);

    // ctx.translate(prevalenceW + 4, -prevalenceH);
    // ctx.fillText("100%", 0, -PDF_FONT_SIZE.small / 2);
    // ctx.translate(0, prevalenceH / 2);
    // ctx.fillText("50%", 0, -PDF_FONT_SIZE.small / 2);
    // ctx.restore();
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

      if (this.selectedNodes.length > 0) {
        canvas.addPage();
        this.drawSelectedNodePage(canvas, ctx, drawingWidth, drawingHeight);
      }
      if (this.isZoomed) {
        canvas.addPage();
        this.drawMCCZoomPage(canvas, ctx, drawingWidth, drawingHeight);
      }

      canvas.save(`delphy-${getTimestampString()}.pdf`);
    } finally {
      this.canvas = null;
    }
  }
}