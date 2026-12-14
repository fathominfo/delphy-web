import { Context2d } from "jspdf";
import { MccTree } from "./pythia/delphy_api";
import { MccRef } from "./pythia/mccref";
import { Pythia } from "./pythia/pythia";
import { SharedState } from "./sharedstate";
import {
  ColorOption, getDenseTimelineIndices, getNodeColor, getTimestampString,
  HI_CONFIDENCE_COLOR, LOW_CONFIDENCE_COLOR, DisplayNode
} from "./ui/common";
import { MccConfig } from "./ui/mccconfig";
import { MccTreeCanvas, NodeHighlight } from "./ui/mcctreecanvas";
import { PdfCanvas } from "./util/pdfcanvas";
import { toFullDateString } from "./pythia/dates";
import { DistributionSeries, TimeDistributionCanvas, margin as timeDistMargin } from "./ui/timedistributioncanvas";
import { ExportFormat, ExportOptions, downloadUrl } from "./export"

const FONT_FAMILY = "MDSystem";

const PDF_FONTS: Array<[path: string, family: string, weight: string]> = [
  ["/assets/fonts/roboto/roboto-bold.ttf", "Roboto", "700"],
  ["/assets/fonts/roboto/roboto-medium.ttf", "Roboto", "500"],
  ["/assets/fonts/MDSystemStandard/MDSystem-Bold.ttf", FONT_FAMILY, "700"],
  ["/assets/fonts/MDSystemStandard/MDSystem-Medium.ttf", FONT_FAMILY, "500"],
  ["/assets/fonts/MDSystemStandard/MDSystem-Regular.ttf", FONT_FAMILY, "400"],
];
type PrintBbox = { x: number; y: number; width: number; height: number };

type Pdf = { canvas: PdfCanvas; ctx: Context2d };
type CanvasCtx = Context2d | CanvasRenderingContext2D;

type NodeSlot = 0 | 1 | 2;
type SelectedNode = { index: number; slot: NodeSlot };
type TextRun = { text: string; bold: boolean };

type LegendItem = { label: string; color: string };
type LegendSpec = { heading: string; items: LegendItem[] };
interface LegendLayout extends LegendSpec {
  columnWidth: number;
  rowsPerColumn: number;
  columns: number;
  width: number;
  height: number;
  fits: boolean;
}

type PageLayout = {
  area: PrintBbox;
  tree: PrintBbox;
  zoom: PrintBbox | null;
  side: PrintBbox;
  charts: {
    tree: PrintBbox;
    zoom: PrintBbox | null;
    labelY: number;
    separatorY: number;
  } | null;
};

const PNG = {
  width: 800,
  height: 1200,
  margin: { top: 20, bottom: 20, left: 20, right: 20 },
  scale: 3,
};

const PDF_PAGE = {
  width: 1224,
  height: 792,
  margin: { top: 60, bottom: 40, left: 80, right: 80 },
  padding: 10,
};


export const PDF_FONT_SIZE = {
  h1: 20,
  h2: 18,
  h3: 16,
  body: 16,
  legend: 14,
  small: 11
};

const LAYOUT = {
  columnGap: 40,
  side: {
    legendGap: 40,
  },
  zoomed: {
    spans: { side: 2, tree: 3, zoom: 3 },
    rightTrim: 80,
  },

  unzoomed: {
    gridColumns: 12,
    spans: { side: 5, tree: 7 },
  },

  bottomChart: {
    height: 80,
    gap: 10,
    plotOffsetY: -PDF_PAGE.padding * 3,
    separatorOffsetY: -PDF_PAGE.padding * 3,
    separatorColor: "rgb(220,220,220)",
    titleLineGap: 4,
  },
};

const NODE_SLOTS = [
  { label: "Node A", seriesId: "node-a", display: DisplayNode.node1 },
  { label: "Node B", seriesId: "node-b", display: DisplayNode.node2 },
  { label: "MRCA", seriesId: "mrca", display: DisplayNode.mrca },
] as const;
const MRCA_SLOT = 2;

const NODE_INFO = {
  titleHeight: PDF_FONT_SIZE.h3 + PDF_PAGE.padding,
  blockGap: PDF_PAGE.padding * 2,
  lineCount: 3,
  lineHeight: PDF_FONT_SIZE.body + 3,
  headingGap: 4,
  markerRadius: 4,
  markerLineWidth: 2.5,
  textIndent: 12,
};

const LEGEND = {
  fontSize: PDF_FONT_SIZE.legend,
  headingHeight: 30,
  lineHeight: 22,
  swatch: 12,
  swatchGap: 8,
  columnGap: 20,
  swatchYShift: 2,
};

const UNZOOMEDTREE = {
  minBoxSize: 1,
  fillColor: [255, 255, 255] as [number, number, number],
  fillAlpha: 0.55,
  boxColor: "#62a6ee",
  boxLineWidth: 1.5,
};

export class MccExporter {
  private mccRef!: MccRef;
  private mcc!: MccTree;
  private mccConfig!: MccConfig;
  private pythia!: Pythia;
  private selection: SelectedNode[] = [];
  private readonly options: ExportOptions;

  constructor(options: ExportOptions) {
    this.options = options;
  }


  async export(format: ExportFormat, sharedState: SharedState): Promise<void> {
    this.pythia = sharedState.pythia;
    this.mccConfig = sharedState.mccConfig;
    this.selection = MccExporter.buildSelection(sharedState);
    this.mccRef = this.pythia.getMcc();
    this.mcc = this.mccRef.getMcc();

    const onScreenColorOption = this.mccConfig.colorOption;
    this.mccConfig.colorOption = this.getColorOption();

    try {
      switch (format) {
      case "newick": this.exportNewick(); break;
      case "pdf": await this.exportPDF(); break;
      case "png": this.exportPNG(); break;
      }
    } finally {
      this.mccConfig.colorOption = onScreenColorOption;
      this.mccRef.release();
    }
  }

  private static buildSelection(sharedState: SharedState): SelectedNode[] {
    const nodes: SelectedNode[] = [];
    const mrca = sharedState.mrcaOfNodes;
    if (mrca !== null && mrca >= 0) nodes.push({ index: mrca, slot: MRCA_SLOT });
    sharedState.nodeList.slice(0, 2).forEach((index, i) => nodes.push({ index, slot: i as 0 | 1 }));
    return nodes;
  }

  private get hasSelection(): boolean {
    return this.selection.length > 0;
  }

  private get isZoomed(): boolean {
    const { verticalZoom, horizontalZoom } = this.mccConfig;
    return verticalZoom > 1 || horizontalZoom > 1;
  }

  private getColorOption(): ColorOption {
    switch (this.options.colorOption) {
    case "metadata": return ColorOption.metadata;
    case "credibility": return ColorOption.confidence;
    default: return ColorOption.none;
    }
  }

  // ----- newick --------------------------------------------------------------

  private exportNewick(): void {
    const innerNodesDefinedAsMrcasOfTips = false;
    const buffer = this.mcc.exportToNewick(innerNodesDefinedAsMrcasOfTips);
    const blob = new Blob([buffer], { type: "application/text;charset=utf-8" });
    downloadUrl(URL.createObjectURL(blob), `delphy-${getTimestampString()}.nwk`);
  }

  // ----- PNG -----------------------------------------------------------------

  private exportPNG(): void {
    const { width, height, margin, scale } = PNG;
    const treeWidth = width - margin.left - margin.right;
    const treeHeight = height - margin.top - margin.bottom;
    // render tree
    const treeBitmap = document.createElement("canvas");
    const treeCtx = treeBitmap.getContext("2d") as CanvasRenderingContext2D;
    const treeCanvas = new MccTreeCanvas(treeBitmap, treeCtx);
    treeBitmap.width = treeWidth * scale;
    treeBitmap.height = treeHeight * scale;
    treeCanvas.width = treeWidth;
    treeCanvas.height = treeHeight;
    treeCtx.scale(scale, scale);
    this.drawTree(treeCanvas, false);

    const page = document.createElement("canvas");
    page.width = width * scale;
    page.height = height * scale;
    const pageCtx = page.getContext("2d") as CanvasRenderingContext2D;
    pageCtx.fillStyle = "#fff";
    pageCtx.fillRect(0, 0, page.width, page.height);
    pageCtx.drawImage(treeBitmap, margin.left * scale, margin.top * scale);

    downloadUrl(page.toDataURL("image/png"), `delphy-${getTimestampString()}.png`);
  }

  // ----- PDF -----------------------------------------------------------------

  private async exportPDF(): Promise<void> {
    const canvas = new PdfCanvas(PDF_PAGE.width, PDF_PAGE.height, "landscape");
    const pdf: Pdf = { canvas, ctx: canvas.getContext() };

    await Promise.all(PDF_FONTS.map(([path, family, weight]) => canvas.addFont(path, family, weight)));

    const overflowLegend = this.drawMainPage(pdf);
    if (overflowLegend) this.drawLegendPage(pdf, overflowLegend);

    canvas.save(`delphy-${getTimestampString()}.pdf`);
  }


  private makeLayout(input: { hasSelection: boolean; hasLegend: boolean; zoomed: boolean }): PageLayout {
    const { hasSelection, hasLegend, zoomed } = input;
    const { margin, padding } = PDF_PAGE;
    const { columnGap } = LAYOUT;

    // --- printable area ---
    const area: PrintBbox = {
      x: margin.left,
      y: margin.top + padding * 2,
      width: PDF_PAGE.width - margin.left - margin.right,
      height: PDF_PAGE.height - margin.top - margin.bottom - padding * 2,
    };

    const chartHeight = hasSelection ? LAYOUT.bottomChart.height : 0;
    const chartGap = hasSelection ? LAYOUT.bottomChart.gap : 0;
    const bodyHeight = area.height - chartHeight - chartGap;
    const chartTop = area.y + bodyHeight + chartGap;

    // --- side panel | tree | zoomed tree  ---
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

    const side: PrintBbox = { x: groupX, y: area.y, width: sideWidth, height: bodyHeight };

    const tree: PrintBbox = {
      x: groupX + sideWidth + sideGap,
      y: area.y,
      width: treeWidth,
      height: bodyHeight,
    };

    const zoom: PrintBbox | null = zoomed
      ? {
        x: tree.x + tree.width + columnGap,
        y: area.y,
        width: zoomWidth - LAYOUT.zoomed.rightTrim,
        height: bodyHeight,
      }
      : null;

    // --- bottom distribution charts ---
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


  private drawMainPage(pdf: Pdf): LegendLayout | null {
    const layout = this.makeLayout({
      hasSelection: this.hasSelection,
      hasLegend: this.mccConfig.colorOption !== ColorOption.none,
      zoomed: this.isZoomed,
    });

    pdf.canvas.drawTitle("Maximum Clade Credibility Tree", layout.tree.x, PDF_PAGE.margin.top, PDF_FONT_SIZE.h1);
    const overview = this.drawOverviewTree(pdf, layout.tree);
    let zoomedTreeCanvas = null;
    if (layout.zoom) {
      pdf.canvas.drawTitle("Selected Area", layout.zoom.x, PDF_PAGE.margin.top, PDF_FONT_SIZE.h1);
      zoomedTreeCanvas = this.drawZoomedTree(pdf, layout.zoom, overview, layout.tree);
    }
    if (layout.charts) this.drawTimeCharts(pdf, layout, overview, zoomedTreeCanvas);
    return this.drawSidePanel(pdf, layout, overview, zoomedTreeCanvas);
  }

  private drawLegendPage(pdf: Pdf, legend: LegendLayout): void {
    const { margin, padding } = PDF_PAGE;
    pdf.canvas.addPage();
    drawLegend(pdf, legend, margin.left, margin.top + padding * 2);
  }

  // ----- trees ---------------------------------------------------------------

  private newTreeCanvas(pdf: Pdf, rect: PrintBbox): MccTreeCanvas {
    const tree = new MccTreeCanvas(pdf.canvas, pdf.ctx);
    tree.width = rect.width;
    tree.height = rect.height;
    return tree;
  }

  private drawOverviewTree(pdf: Pdf, rect: PrintBbox): MccTreeCanvas {
    const tree = this.newTreeCanvas(pdf, rect);
    drawFrom(pdf.ctx, rect.x, rect.y, () => {
      this.drawTree(tree, false, pdf.canvas);
      if (!this.isZoomed) this.drawNodeMarkers(pdf.ctx, tree);
    });
    return tree;
  }

  private drawZoomedTree(pdf: Pdf, rect: PrintBbox, overview: MccTreeCanvas, overviewRect: PrintBbox): MccTreeCanvas {
    const { canvas, ctx } = pdf;
    const zoomed = this.newTreeCanvas(pdf, rect);

    drawFrom(ctx, rect.x, rect.y, () => {
      this.drawTree(zoomed, true, canvas);

      const [first, second] = zoomed.verticalTips;
      const tipsTooClose = !!(first && second &&
        Math.abs(zoomed.getZoomY(second.index) - zoomed.getZoomY(first.index)) <= PDF_FONT_SIZE.small);
      zoomed.drawTipLabels(canvas, FONT_FAMILY, this.getHighlights(zoomed), !tipsTooClose);
    });

    this.drawSelectedAreaOnUnzoomedTree(pdf, overview, zoomed, overviewRect);
    drawFrom(ctx, overviewRect.x, overviewRect.y, () => this.drawNodeMarkers(ctx, overview, 2.5));
    return zoomed;
  }

  private drawSelectedAreaOnUnzoomedTree(pdf: Pdf, overview: MccTreeCanvas, zoomed: MccTreeCanvas, overviewRect: PrintBbox): void {
    const { canvas, ctx } = pdf;
    const bounds = zoomed.getZoomBoundsNormalized();
    const treeArea = overview.getTreeArea();

    const w = Math.max(UNZOOMEDTREE.minBoxSize, bounds.width * treeArea.width);
    const h = Math.max(UNZOOMEDTREE.minBoxSize, bounds.height * treeArea.height);
    const x = Math.min(treeArea.x + bounds.x * treeArea.width, treeArea.x + treeArea.width - w);
    const y = Math.min(treeArea.y + bounds.y * treeArea.height, treeArea.y + treeArea.height - h);

    canvas.fillRectWithAlpha(
      overviewRect.x, overviewRect.y, overview.width, overview.height, UNZOOMEDTREE.fillColor, UNZOOMEDTREE.fillAlpha
    );

    drawFrom(ctx, overviewRect.x, overviewRect.y, () => {
      //draw the tree inside the selection box
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
      this.drawTree(overview, false, canvas);
      ctx.restore();

      ctx.strokeStyle = UNZOOMEDTREE.boxColor;
      ctx.lineWidth = UNZOOMEDTREE.boxLineWidth;
      ctx.strokeRect(x, y, w, h);
    });
  }

  private drawTree(treeCanvas: MccTreeCanvas, zoom: boolean, pdfCanvas: PdfCanvas | null = null): void {
    const { mccRef, mccConfig, mcc, pythia } = this;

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
    treeCanvas.positionTreeNodes(mcc, mccRef.getNodeConfidence(), pythia?.getAbsoluteMccIndex());
    treeCanvas.setColors(mcc);

    const minDate = mcc.getTimeOf(mcc.getRootIndex());
    const maxDate = pythia.maxDate;
    const timelineIndices = getDenseTimelineIndices(minDate, maxDate);

    if (!pdfCanvas) {
      treeCanvas.draw(minDate, maxDate, timelineIndices);
      return;
    }
    if (zoom) {
      const ctx = pdfCanvas.getContext();
      ctx.beginPath();
      ctx.rect(0, 0, treeCanvas.width + LAYOUT.zoomed.rightTrim, treeCanvas.height * 0.95);
      ctx.clip();
    }
    treeCanvas.draw(minDate, maxDate, timelineIndices, pdfCanvas);
  }

  // ----- selected nodes: markers & highlights --------------------------------

  private drawNodeMarkers(ctx: CanvasCtx, tree: MccTreeCanvas, radius = 4): void {
    for (const { index, slot } of this.selection) {
      tree.highlightNode(ctx as Context2d, index, getNodeColor(NODE_SLOTS[slot].display), slot === MRCA_SLOT, radius);
    }
  }

  private getHighlights(tree: MccTreeCanvas): NodeHighlight[] {
    return this.selection.map(({ index, slot }) => {
      const tips = this.pythia.getMccNodeTips(index);
      return {
        nodeIndex: index,
        color: getNodeColor(NODE_SLOTS[slot].display),
        label: tips.length === 1 ? `${tree.getTipId(tips[0])}` : NODE_SLOTS[slot].label,
        isMrca: slot === MRCA_SLOT,
      };
    });
  }

  // ----- left: legend + selected node info ----------------------------

  //returns a legend layout if the legend had to be moved to its own page
  private drawSidePanel(
    pdf: Pdf, layout: PageLayout, overview: MccTreeCanvas, zoomed: MccTreeCanvas | null
  ): LegendLayout | null {
    const { side, area } = layout;
    let overflowLegend: LegendLayout | null = null;

    let legend: LegendLayout | null = null;
    const spec = side.width > 0 ? this.legendSpec(overview) : null; // always draw full set of legends, for now
    const nodeInfoHeight = this.nodesInfoHeight();
    if (spec) {
      const spaceNeededBelow = this.hasSelection ? nodeInfoHeight + LAYOUT.side.legendGap : 0;
      const availableHeight = side.height - spaceNeededBelow;

      const candidate = layoutLegend(pdf.canvas, spec, side.width, availableHeight);
      if (candidate.fits) {
        legend = candidate;
      } else {
        overflowLegend = layoutLegend(pdf.canvas, spec, area.width, area.height);
      }
    }
    let cursorY = PDF_PAGE.margin.top;

    if (this.hasSelection) {
      this.drawNodesInfo(pdf, overview, side.x, cursorY);
      cursorY += nodeInfoHeight + LAYOUT.side.legendGap;
    }

    if (legend) {
      drawLegend(pdf, legend, side.x, cursorY);
    }
    return overflowLegend;
  }
  private legendSpec(tree: MccTreeCanvas): LegendSpec | null {
    const { colorOption, metadataField, confidenceThreshold } = this.mccConfig;

    if (colorOption === ColorOption.confidence) {
      const threshold = 100 * confidenceThreshold;
      return {
        heading: "Credibility",
        items: [
          { label: `Under ${threshold}%`, color: LOW_CONFIDENCE_COLOR },
          { label: `Over ${threshold}%`, color: HI_CONFIDENCE_COLOR },
        ],
      };
    }

    if (colorOption === ColorOption.metadata && metadataField !== null) {
      const colors = tree.getLegendColors();
      if (colors && colors.size > 0) {
        return {
          heading: String(metadataField),
          items: [...colors].map(([label, color]) => ({ label, color })),
        };
      }
    }
    return null;
  }

  // ----- selected nodes: text blocks -----------------------------------------
  private get nodeBlockHeight(): number {
    return PDF_FONT_SIZE.h3 + NODE_INFO.headingGap + NODE_INFO.lineHeight * NODE_INFO.lineCount;
  }

  private nodesInfoHeight(): number {
    const count = this.selection.length;
    if (count === 0) return 0;
    return NODE_INFO.titleHeight + count * this.nodeBlockHeight + (count - 1) * NODE_INFO.blockGap;
  }

  private drawNodesInfo(pdf: Pdf, tree: MccTreeCanvas, x: number, y: number): void {
    const confidence = this.mccRef.getNodeConfidence();
    pdf.canvas.drawTitle("Selected Nodes", x, PDF_PAGE.margin.top);

    const rowHeight = this.nodeBlockHeight + NODE_INFO.blockGap;
    this.selection.forEach((node, row) => {
      const blockY = y + NODE_INFO.titleHeight + row * rowHeight;
      this.drawSingleNodeInfo(pdf, tree, node, confidence[node.index], x, blockY);
    });
  }

  private nodeInfoLines(tree: MccTreeCanvas, nodeIndex: number, confidence: number): TextRun[][] {
    const plain = (text: string): TextRun => ({ text, bold: false });
    const bold = (text: string): TextRun => ({ text, bold: true });

    const tips = this.pythia.getMccNodeTips(nodeIndex);
    const isSingleTip = tips.length === 1;
    const lines: TextRun[][] = [];

    // line 1: what the node is
    lines.push(isSingleTip
      ? [plain("Tip "), bold(`${tree.getTipId(tips[0])}`)]
      : [bold(`${tips.length}`), plain(" tips, monophyletic in "),
        bold(`${(confidence * 100).toFixed(2)}%`), plain(" of base trees")]);

    // line 2: when
    const date = toFullDateString(tree.nodeTimes[nodeIndex]);
    if (date) {
      lines.push([plain(isSingleTip ? "Sample time: " : "Mean time: "), bold(date)]);
    }

    // line 3: metadata
    const metadata = this.mccConfig.metadataField === null ? null : tree.metadataNodeValues;
    if (metadata && metadata.length > 0) {
      lines.push([plain(isSingleTip ? "Metadata: " : "Estimated metadata: "), bold(metadata[nodeIndex] ?? "")]);
    }
    return lines;
  }


  private drawSingleNodeInfo(
    { canvas, ctx }: Pdf, tree: MccTreeCanvas, node: SelectedNode,
    confidence: number, x: number, y: number
  ): void {
    const color = getNodeColor(NODE_SLOTS[node.slot].display);
    const isMrca = node.slot === MRCA_SLOT;

    ctx.save();
    ctx.textBaseline = "top";
    ctx.translate(x, y);

    ctx.beginPath();
    ctx.arc(0, PDF_FONT_SIZE.h2 / 2 - 2, NODE_INFO.markerRadius, 0, 2 * Math.PI, isMrca);
    ctx.fillStyle = isMrca ? color : "rgb(255,255,255)";
    ctx.strokeStyle = color;
    ctx.lineWidth = NODE_INFO.markerLineWidth;
    ctx.fill();
    ctx.stroke();

    ctx.translate(NODE_INFO.textIndent, 0);
    ctx.fillStyle = color;
    canvas.setFontSize(PDF_FONT_SIZE.h2);
    canvas.setFont(FONT_FAMILY, "700");
    ctx.fillText(NODE_SLOTS[node.slot].label, 0, 0);


    canvas.setFontSize(PDF_FONT_SIZE.body);
    let lineY = PDF_FONT_SIZE.h2 + NODE_INFO.headingGap;
    for (const runs of this.nodeInfoLines(tree, node.index, confidence)) {
      let runX = 0;
      for (const run of runs) {
        canvas.setFont(FONT_FAMILY, run.bold ? "700" : "500");
        ctx.fillText(run.text, runX, lineY);
        runX += canvas.getTextWidth(run.text);
      }
      lineY += NODE_INFO.lineHeight;
    }
    ctx.restore();
  }

  // ----- time distribution -------------------------------------

  private drawTimeCharts(pdf: Pdf, layout: PageLayout, overview: MccTreeCanvas, zoomed: MccTreeCanvas | null): void {
    const { ctx } = pdf;
    const { area, tree, zoom, side, charts } = layout;
    if (!charts) return;

    const { series, minDate, maxDate } = this.buildDistribution();

    this.drawTimeDistribution(pdf, series, minDate, maxDate, {
      x: tree.x + overview.getZoomX(minDate),
      y: charts.tree.y,
      width: overview.getZoomX(maxDate) - overview.getZoomX(minDate),
      height: charts.tree.height,
    });

    // under the zoomed tree
    if (zoomed && zoom && charts.zoom) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(charts.zoom.x, charts.zoom.y, charts.zoom.width, charts.zoom.height);
      ctx.clip();
      this.drawTimeDistribution(pdf, series, minDate, maxDate, {
        x: zoom.x + zoomed.getZoomX(minDate),
        y: charts.zoom.y,
        width: zoomed.getZoomX(maxDate) - zoomed.getZoomX(minDate),
        height: charts.zoom.height,
      });
      ctx.restore();
    }

    // separator line
    // ctx.save();
    // ctx.strokeStyle = LAYOUT.bottomChart.separatorColor;
    // ctx.lineWidth = 1;
    // ctx.beginPath();
    // ctx.moveTo(area.x, charts.separatorY);
    // ctx.lineTo(area.x + area.width, charts.separatorY);
    // ctx.stroke();
    // ctx.restore();
    pdf.canvas.drawTitle("Time Distribution and KDE Median", side.x, charts.labelY + PDF_FONT_SIZE.h3);
    pdf.canvas.drawTitle("of selected node(s)", side.x, charts.labelY + PDF_FONT_SIZE.h3 * 2, PDF_FONT_SIZE.body, 500);
  }

  private buildDistribution(): { series: DistributionSeries[]; minDate: number; maxDate: number } {
    const { mcc, pythia } = this;
    const rootIndex = mcc.getRootIndex();
    const timesOf = (nodeIndex: number): number[] => pythia.getNodeTimeDistribution(nodeIndex, mcc);

    const series = [new DistributionSeries("Root", timesOf(rootIndex), "root", "rgba(80,80,80,1)")];
    for (const { index, slot } of this.selection) {
      const { label, seriesId, display } = NODE_SLOTS[slot];
      series.push(new DistributionSeries(label, timesOf(index), seriesId, getNodeColor(display)));
    }
    return { series, minDate: mcc.getTimeOf(rootIndex), maxDate: pythia.maxDate };
  }

  private drawTimeDistribution(
    pdf: Pdf, series: DistributionSeries[], minDate: number, maxDate: number, plot: PrintBbox
  ): void {
    const { canvas, ctx } = pdf;
    drawFrom(ctx, plot.x - 0.5, plot.y, () => {
      const chart = new TimeDistributionCanvas(series, minDate, maxDate, canvas, null);
      chart.setFixedSize(plot.width + timeDistMargin.right, plot.height);
      canvas.setFont(FONT_FAMILY, "400");
      canvas.setFontSize(PDF_FONT_SIZE.small);
      chart.drawPdf(canvas);
    });
  }
}

// --------- helpers ------------
function drawFrom(ctx: CanvasCtx, x: number, y: number, draw: () => void): void {
  ctx.save();
  ctx.translate(x, y);
  draw();
  ctx.restore();
}


function drawLegend({ canvas, ctx }: Pdf, legend: LegendLayout, x: number, y: number): void {
  ctx.save();
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#000";

  const { margin, padding } = PDF_PAGE;
  canvas.drawTitle("Legend", margin.left, y);
  canvas.setFont(FONT_FAMILY, "700");
  canvas.setFontSize(PDF_FONT_SIZE.h3);
  y += PDF_FONT_SIZE.h1 + padding;
  ctx.fillText(legend.heading, x, y);

  canvas.setFont(FONT_FAMILY, "400");
  canvas.setFontSize(LEGEND.fontSize);

  legend.items.forEach((item, i) => {
    const column = Math.floor(i / legend.rowsPerColumn);
    const row = i % legend.rowsPerColumn;
    const colX = x + column * legend.columnWidth;
    const baseline = y + LEGEND.headingHeight + row * LEGEND.lineHeight;

    ctx.fillStyle = item.color;
    ctx.fillRect(colX, baseline - LEGEND.swatch + LEGEND.swatchYShift, LEGEND.swatch, LEGEND.swatch);
    ctx.fillStyle = "#000";
    ctx.fillText(item.label, colX + LEGEND.swatch + LEGEND.swatchGap, baseline);
  });
  ctx.restore();
}


function layoutLegend(
  canvas: PdfCanvas, spec: LegendSpec, maxWidth: number, maxHeight: number
): LegendLayout {
  canvas.setFont(FONT_FAMILY, "400");
  canvas.setFontSize(LEGEND.fontSize);

  const count = spec.items.length;
  const widestLabel = Math.max(...spec.items.map(item => canvas.getTextWidth(item.label)), 0);
  const columnWidth = LEGEND.swatch + LEGEND.swatchGap + widestLabel + LEGEND.columnGap;

  // 3 columns max
  const maxColumns = Math.min(3, Math.max(1, Math.floor((maxWidth + LEGEND.columnGap) / columnWidth)));

  const maxRows = Math.max(1, Math.floor((maxHeight - LEGEND.headingHeight) / LEGEND.lineHeight));
  let rowsPerColumn = Math.max(1, Math.min(count, maxRows));
  let columns = Math.max(1, Math.ceil(count / rowsPerColumn));
  const fits = columns <= maxColumns;

  if (!fits) {
    columns = maxColumns;
    rowsPerColumn = Math.max(1, Math.ceil(count / columns));
  }

  return {
    ...spec,
    columnWidth,
    rowsPerColumn,
    columns,
    fits,
    width: columns * columnWidth - LEGEND.columnGap,
    height: LEGEND.headingHeight + rowsPerColumn * LEGEND.lineHeight,
  };
}