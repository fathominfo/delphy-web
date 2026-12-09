import { PhyloTree, MccTree, BlobTree, SummaryBlobTree, kNoNode, kNoBranch } from "../../pythia/delphy_api";
import { SharedState } from "../../sharedstate";
import { getTimelineIndices, UNSET } from "../common";
import { DateLabel } from "../datelabel";
import { UIScreen } from "../uiscreen";
import { BaseTreeCanvas } from "./basetreecanvas";
import { BaseTreeScrubber } from "./basetreescrubber";
import { PoplarCanvas } from "./poplarcanvas";
import { PoplarChart, SelectNodeCallback, SelectTreeCallback } from "./poplarcommon";
import { PoplarData } from "./poplardata";

export class PoplarUI extends UIScreen {
  scrubber: BaseTreeScrubber;
  baseTreeCanvas: BaseTreeCanvas;
  poplarCanvas: PoplarCanvas;
  poplarData: PoplarData;
  selectedTree = 0;
  earliestRootDate = UNSET;
  prevalenceLabel: HTMLLabelElement;

  constructor(sharedState: SharedState, divSelector: string) {
    super(sharedState, divSelector);
    const treeSelectCallback: SelectTreeCallback = (index: number)=>this.handleTreeSelect(index);
    const nodeSelectCallback: SelectNodeCallback = (index: number, src: PoplarChart) => this.handleNodeSelect(index, src);
    this.scrubber = new BaseTreeScrubber(treeSelectCallback);
    let canvas: HTMLCanvasElement = this.div.querySelector("#poplar--basetree-container canvas.poplar--main") as HTMLCanvasElement;
    this.baseTreeCanvas = new BaseTreeCanvas(canvas, nodeSelectCallback);
    canvas = this.div.querySelector("#poplar--container canvas.poplar--main") as HTMLCanvasElement;
    this.poplarData = new PoplarData();
    this.poplarCanvas = new PoplarCanvas(canvas, this.poplarData, nodeSelectCallback);


    const prevalenceThreshold = this.poplarData.threshold * 100;
    this.prevalenceLabel = this.div.querySelector("#poplar--minlinpct") as HTMLLabelElement;
    const prevInput = this.prevalenceLabel.querySelector("input") as HTMLInputElement;
    prevInput.setAttribute("value", `${prevalenceThreshold}`);
    const prevReadout = this.prevalenceLabel.querySelector(".poplar-value") as HTMLSpanElement;
    prevReadout.textContent = `${prevalenceThreshold}%`;
    prevInput.addEventListener("input", ()=>{
      const value = parseInt(prevInput.value);
      this.poplarData.setPrevalenceThreshold(value/100);
      this.poplarCanvas.resetColors();
      requestAnimationFrame(()=>{
        prevReadout.textContent = `${value}%`;
        this.poplarCanvas.draw();
      });
    });
    const populationInput = this.div.querySelector("#poplar--population input") as HTMLInputElement;
    populationInput.addEventListener("change", ()=>{
      const scaleIt = populationInput.checked;
      this.poplarData.setPopscaled(scaleIt);
      this.poplarCanvas.startPopScaleAnimation();

    });
  }





  activate() {
    super.activate();
    if (!this.pythia) return;
    const mccRef = this.pythia.getMcc();
    const mcc = mccRef.getMcc();
    const numBaseTrees = mcc.getNumBaseTrees();
    this.earliestRootDate = Number.MAX_VALUE;
    let tree: PhyloTree;
    let rootIndex: number;
    for (let i = 0; i < numBaseTrees; i++) {
      tree = mcc.getBaseTree(i);
      rootIndex = tree.getRootIndex();
      this.earliestRootDate = Math.min(this.earliestRootDate, tree.getTimeOf(rootIndex));
    }
    this.logSummaryBlobTree(mcc);
    mccRef.release();
    this.scrubber.setData(numBaseTrees);
    this.poplarData.setPythia(this.pythia, this.sharedState.filename);
    requestAnimationFrame(()=>{
      this.resize();
    });
  }


  /*
  Example usage of a SummaryBlobTree: derive a blob tree for each of the base
  trees of the MCC tree (i.e., all the post-burn-in trees), accumulate how often
  each blob fingerprint shows up in an aggregator, derive a summary blob tree
  from the last blob tree and the supports accumulated, and print it to the
  console.
  */
  logSummaryBlobTree(mcc: MccTree) {
    if (!this.pythia) return;
    const numBaseTrees = mcc.getNumBaseTrees();
    if (numBaseTrees === 0) return;

    const start = Date.now();
    const aggregator = this.pythia.newBlobSupportAggregator();
    const blobTrees: BlobTree[] = [];
    let summaryBlobTree: SummaryBlobTree | undefined = undefined;
    try {
      for (let i = 0; i < numBaseTrees; i++) {
        const blobTree = this.pythia.deriveBlobTree(mcc.getBaseTree(i));
        blobTrees.push(blobTree);
        aggregator.addBlobTree(blobTree);
      }
      const aggregateElapsed = Date.now() - start;

      // Any blob tree can donate the topology, but typically it's the most recent one
      const topologyIndex = numBaseTrees - 1;
      const topologyBlobTree = blobTrees[topologyIndex];
      const summaryStart = Date.now();
      // The phylo tree that donated the topology blob tree must be passed along (it is owned by the MCC tree)
      // Default thresholds: 99% for posterior support, 95% for root support
      summaryBlobTree = this.pythia.deriveSummaryBlobTree(
        aggregator, topologyBlobTree, mcc.getBaseTree(topologyIndex));
      const summaryElapsed = Date.now() - summaryStart;

      const summary = summaryBlobTree;
      console.debug(``);
      console.debug(`Summary Blob Tree`);
      console.debug(`-----------------`);
      console.debug(`${numBaseTrees} post-burn-in trees, topology from tree ${topologyIndex}: ` +
                    `${summary.getSize()} of ${topologyBlobTree.getSize()} blobs kept`);
      const fp = (fingerprint: bigint) => fingerprint.toString(16).padStart(16, "0");
      const go = (summaryBlob: number, level: number): void => {
        const support = summary.getPosteriorSupportOf(summaryBlob);
        if (summary.getBlobOf(summaryBlob) === -1) {
          // The root is always the pseudoroot, and its support is root support
          console.debug(`${"|".repeat(level)} [${summaryBlob}] = pseudoroot of ` +
                        `${summary.getNumPseudorootBlobs()} blobs in topology tree, ` +
                        `root support ${(100 * support).toFixed(1)}%`);
        } else {
          console.debug(`${"|".repeat(level)} [${summaryBlob}] = blob [${summary.getBlobOf(summaryBlob)}] ` +
                        `in topology tree, support ${(100 * support).toFixed(1)}%`);
        }
        for (const child of summary.getChildrenOf(summaryBlob)) {
          go(child, level+1);
        }
      };
      go(summary.getRootIndex(), 0);

      console.debug(`Rooty blobs (95% root support):`);
      for (const fingerprint of aggregator.getRootyBlobFingerprints()) {
        console.debug(`  ${fp(fingerprint)}: root support ` +
                      `${(100 * aggregator.getPosteriorRootSupportOf(fingerprint)).toFixed(1)}%`);
      }

      // Blobs in the topology blob tree folded into the pseudoroot; the donor's root blob and connectors need not be rooty
      console.debug(`Pseudoroot blobs:`);
      for (const blob of summary.getPseudorootBlobs()) {
        const fingerprint = topologyBlobTree.getFingerprintOf(blob);
        console.debug(`  blob [${blob}] ${fp(fingerprint)}: root support ` +
                      `${(100 * aggregator.getPosteriorRootSupportOf(fingerprint)).toFixed(1)}%`);
      }

      const stateLetters = (states: number): string =>
        [[1, "A"], [2, "C"], [4, "G"], [8, "T"]].filter(([bit]) => (states & (bit as number)) !== 0)
          .map(([, letter]) => letter).join("");
      const refLetters = ["A", "C", "G", "T"];
      const pseudorootSequence = summary.queryPseudorootSequence();
      console.debug(`Pseudoroot sequence (sites where some pseudoroot blob differs from the reference):`);
      for (const [site, {refState, states}] of Object.entries(pseudorootSequence.sites)) {
        console.debug(`  site ${site}: ${refLetters[refState]} -> {${stateLetters(states)}}`);
      }

      const rows: Record<number, Record<string, unknown>> = {};
      for (let summaryBlob = 0; summaryBlob < summary.getSize(); summaryBlob++) {
        rows[summaryBlob] = {
          fingerprint: summary.getFingerprintOf(summaryBlob).toString(16).padStart(16, "0"),
          blob: summary.getBlobOf(summaryBlob),
          parent: summary.getParentIndexOf(summaryBlob),
          children: summary.getChildrenOf(summaryBlob).join(","),
          posteriorSupport: summary.getPosteriorSupportOf(summaryBlob),
        };
      }
      console.table(rows);
      console.debug(`blob trees + support aggregation took ${aggregateElapsed} ms, ` +
                    `summary blob tree derivation took ${summaryElapsed} ms`);
    } finally {
      // The summary blob tree refers to the aggregator and the topology blob tree, so delete it first
      summaryBlobTree?.delete();
      aggregator.delete();
      for (const blobTree of blobTrees) {
        blobTree.delete();
      }
    }
  }

  resize() {
    if (this.pythia) {
      this.baseTreeCanvas.sizeCanvas();
      this.poplarCanvas.sizeCanvas();
      const dateLabels: DateLabel[] = getTimelineIndices(this.earliestRootDate, this.pythia.maxDate);
      requestAnimationFrame(()=>{
        /*
        Hack alert: we use flexbox and other responsive techniques to layout
        the page, but we want the canvas size to match it in order to accurately
        read mouse positions. Sadly, this seems to require a couple iterations
        for the layout to stabilize: the page gets laid out, we try to set the
        size of the canvas to match the computed style, but that update to the
        dom triggers another layout reflow. Setting the canvas size twice _seems_
        to be enough, but there has to be a better way [mark 261023].
        */
        this.poplarCanvas.sizeCanvas();
        /*
        we use the number of pixels in the canvas to drive the number of date
        samples in the chart, so retrigger the data collection step here
        */
        this.handleTreeSelect(this.selectedTree);
        requestAnimationFrame(() => {
          if (this.pythia) {
            this.baseTreeCanvas.draw(this.earliestRootDate, this.pythia.maxDate, dateLabels);
            this.poplarCanvas.draw();
          }
        });
      });
    }
  }



  handleTreeSelect(index: number) {
    if (!this.pythia) return;
    console.debug(`\n      handleTreeSelect\n`);
    const start = Date.now();
    this.scrubber.setSelectedTree(index);
    const mccRef = this.pythia.getMcc();
    const mcc = mccRef.getMcc();
    const baseTree = mcc.getBaseTree(index);
    mccRef.release();
    this.baseTreeCanvas.positionTreeNodes(baseTree);
    /*
    get the y position of nodes in the tree so that the poplar
    canvas can follow it
    */
    const nodeYs = this.baseTreeCanvas.getNodeYs();
    const dateLabels: DateLabel[] = getTimelineIndices(this.earliestRootDate, this.pythia.maxDate);
    this.poplarData.setSelectedTree(index, this.poplarCanvas.xSpan, nodeYs, this.earliestRootDate, this.pythia.maxDate, dateLabels);
    // console.debug(`threshold: ${this.poplarData.threshold}, ${this.poplarData.topNodes.length} nodes`);
    this.poplarCanvas.resetColors();
    // const threshold = Math.round(this.poplarData.threshold * 100);
    // (this.prevalenceLabel.querySelector("input") as HTMLInputElement).value = `${threshold}`;
    // (this.prevalenceLabel.querySelector(".poplar-value") as HTMLSpanElement).textContent = `${threshold}%`;

    this.baseTreeCanvas.topNodes = this.poplarData.topNodes;
    requestAnimationFrame(() => {
      if (this.pythia) {
        const start = Date.now();
        this.baseTreeCanvas.draw(this.earliestRootDate, this.pythia.maxDate, dateLabels);
        this.poplarCanvas.draw();
        console.debug(`poplar draw took ${Date.now() - start} ms`);
      }
    });
    console.debug(`handleTreeSelect took ${Date.now() - start} ms`);

    const blobStart = Date.now();
    const blobTree = this.pythia.deriveBlobTree(baseTree);
    const blobElapsed = Date.now() - blobStart;  // Only the derivation, but reported at the very end

    console.debug(`blob tree size: ${blobTree.getSize()} blobs`);

    console.debug(``);
    console.debug(`Base Tree`);
    console.debug(`---------`);
    function goTree(node: number, level: number) {
      if (node === baseTree.getRootIndex()) {
        console.debug(`${"|".repeat(level)} ${node} (in [${blobTree.node2blob(node)}])`);
      } else {
        const branch = node;
        const branchEnd = branch;
        const branchStart = baseTree.getParentIndexOf(branchEnd);
        console.debug(`${"|".repeat(level)} ${node} (in [${blobTree.node2blob(node)}]) from branch ${branchStart}-${branchEnd} (in [${blobTree.branch2blob(branch)}])`);
      }
      if (baseTree.getNumChildrenOf(node) === 2) {
        goTree(baseTree.getLeftChildIndexOf(node), level+1);
        goTree(baseTree.getRightChildIndexOf(node), level+1);
      }
    }
    goTree(baseTree.getRootIndex(), 0);

    console.debug(``);
    console.debug(`Blob Tree`);
    console.debug(`---------`);
    const blobsVisited = new Set<number>();
    function go(node: number, level: number) {
      console.debug(`${"|".repeat(level)} [${node}]`);
      blobsVisited.add(node);
      for (const child of blobTree.getChildrenOf(node)) {
        go(child, level+1);
      }
    }
    go(blobTree.getRootIndex(), 0);
    const blobs = [...blobsVisited].sort((a, b) => a - b);

    function seedOf(node: number): string {
      const seedNode = blobTree.getSeedNodeOf(node);
      const seedBranch = blobTree.getSeedBranchOf(node);
      if (seedNode !== kNoNode) {
        return `n${seedNode}`;
      } else if (seedBranch !== kNoBranch) {
        const branchEndNode = seedBranch;
        const branchStartNode = baseTree.getParentIndexOf(seedBranch);
        return `b${branchStartNode}-${branchEndNode}`;
      } else {
        return `THIS CAN'T HAPPEN!`;
      }
    }
    const rows: Record<number, Record<string, unknown>> = {};
    for (const blob of blobs) {
      rows[blob] = {
        fingerprint: blobTree.getFingerprintOf(blob).toString(16).padStart(16, "0"),
        parent: blobTree.getParentIndexOf(blob),
        children: blobTree.getChildrenOf(blob).join(","),
        seed: seedOf(blob),
        treeNodes: blobTree.getTreeNodesBehind(blob).map(node => `${node}`).join(","),
        treeBranches: blobTree.getTreeBranchesBehind(blob).map(branch => `${baseTree.getParentIndexOf(branch)}-${branch}`).join(","),
        blobSequence: blobTree.queryBlobSequence(blob),
      };
    }
    console.table(rows);

    blobTree.delete();

    console.debug(`blob tree calculations took ${blobElapsed} ms`);
  }

  handleNodeSelect(nodeIndex: number, src: PoplarChart) {
    this.poplarCanvas.setSelectedNode(nodeIndex, src);
    this.baseTreeCanvas.setSelectedNode(nodeIndex);
  }
}
