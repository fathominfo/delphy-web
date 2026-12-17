import { MccExporter } from '../mccexporter';
import {Pythia} from '../pythia/pythia';
import {SharedState} from '../sharedstate';
import { ZoomFnc, getPercentLabel } from './common';
import { ExportFormat } from "../mccexporter";

const EXPORT_BUTTON_IDS: Record<ExportFormat, string> = {
  png: "export-png-btn",
  pdf: "export-pdf-btn",
  newick: "export-newick-btn",
};

export class UIScreen {
  div: HTMLDivElement;
  pythia: Pythia | null;
  sharedState: SharedState;
  resizeHandler: ()=>void;
  zoomHandler: ZoomFnc;
  isApobecEnabled: boolean;
  exportBindings: {el: HTMLButtonElement, handler: (event: Event)=>void}[];
  isExporting = false;


  constructor(sharedState: SharedState, selector: string) {
    const maybeDiv = document.querySelector(selector) as HTMLDivElement;
    if (!maybeDiv) {
      throw new Error(`could not create UIScreen for "${selector}"`);
    }
    this.div = maybeDiv;
    this.sharedState = sharedState;
    this.resizeHandler = ()=>this.resize();
    this.pythia = null;
    this.isApobecEnabled = false;
    this.zoomHandler = (vZoom: number, vZoomScroll: number, hZoom: number, hZoomScroll: number) => {
      console.debug(`if we could zoom, we would zoom to ${hZoom * 100}%, ${vZoom * 100}% vertical centered at ${hZoomScroll * 100}, ${vZoomScroll * 100}`);
    };
    this.exportBindings=[];
  }

  resize() {} // eslint-disable-line @typescript-eslint/no-empty-function

  activate() {
    this.pythia = this.sharedState.pythia;
    this.isApobecEnabled = this.pythia.runParams?.apobecEnabled || false;
    // this.worker.onmessage = (message:any)=>this.handleMessage(message.data);
    window.addEventListener('resize', this.resizeHandler);
    setTimeout(()=>this.resize(), 10);
    this.sharedState.mccConfig.bind(this.div.querySelector('.mcc-display-options'), this.zoomHandler);
    this.div.querySelectorAll(".cred-threshold").forEach(ele=>{
      (ele as HTMLSpanElement).innerText = `${getPercentLabel(this.sharedState.mccConfig.confidenceThreshold)}%`;
    });
    this.setupExport();
  }

  setupExport(){
    const panel = this.div.querySelector(".tree-export") as HTMLDivElement | null;
    if (!panel) return;
    const buttons = (Object.keys(EXPORT_BUTTON_IDS) as ExportFormat[]).map(format => ({
      format,
      el: panel.querySelector(`#${EXPORT_BUTTON_IDS[format]}`) as HTMLButtonElement,
    }));

    const disableDownloadButton = (disabled: boolean) => buttons.forEach(({ el }) => { el.disabled = disabled; });

    if (this.exportBindings.length > 0) this.removeExport();
    buttons.forEach(({ format, el }) => {
      if (!el) return;
      const handler = async (event: Event) => {
        event.preventDefault();
        if (this.isExporting) return;
        this.isExporting = true;
        disableDownloadButton(true);
        try {
          await new MccExporter().export(format, this.sharedState);
        } catch (err) {
          console.error("Export failed: ", err);
        } finally {
          this.isExporting = false;
          disableDownloadButton(false);
        }
      };
      el.addEventListener("click", handler);
      this.exportBindings.push({ el, handler });
    });
    console.log(this.exportBindings)
  }

  removeExport() {
    this.exportBindings.forEach(({ el, handler }) => { el.removeEventListener("click", handler) });
    this.exportBindings = [];
  }

  deactivate() {
    this.removeExport();
    this.pythia = null;
    window.removeEventListener('resize', this.resizeHandler);
    this.sharedState.mccConfig.unbind();
  }

  // handleMessage(){}

}
