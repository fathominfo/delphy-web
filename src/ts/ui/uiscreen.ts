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
    this.removeExport();

    const panel = this.div.querySelector(".tree-export") as HTMLDivElement;
    const buttons = (Object.keys(EXPORT_BUTTON_IDS) as ExportFormat[]).map(format => ({
      format,
      el: panel.querySelector(`#${EXPORT_BUTTON_IDS[format]}`) as HTMLButtonElement,
    }));
    let exporting = false;

    const disableDownloadButton = (disabled: boolean) => buttons.forEach(({ el }) => { el.disabled = disabled; });

    buttons.forEach(({ format, el }) => {
      el.addEventListener("click", async (event) => {
        event.preventDefault();
        if (exporting) return;

        exporting = true;
        disableDownloadButton(true);
        try {
          await new MccExporter().export(format, this.sharedState);
        } catch (err) {
          console.error("Export failed: ", err);
        } finally {
          exporting = false;
          disableDownloadButton(false);
        }
      });
    });
  }

  removeExport(){
    this.exportBindings.forEach(({ el, handler }) => el.removeEventListener("click", handler));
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
