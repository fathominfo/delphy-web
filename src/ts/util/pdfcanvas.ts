import { jsPDF, Context2d } from "jspdf";
import { PDF_FONT_SIZE } from "../mccexporter";
// import {MD500FontFile} from '../lib/mdsystem-500.js';
// import {MD700FontFile} from '../lib/mdsystem-700.js';
// console.debug("jsPdf font files", MD500FontFile, MD700FontFile);

type Orientation = "landscape" | "portrait"

const UI_COLORS = {
  title: "#111"
}
export class PdfCanvas {

  width: number;
  height: number;
  orientation: Orientation;
  doc: jsPDF;
  ctx: Context2d;
  parentNode = null;
  style: any = {}; // eslint-disable-line  @typescript-eslint/no-explicit-any
  offsetTop = 0;

  constructor(width: number, height: number, orientation: Orientation = "portrait") {
    this.width = width;
    this.height = height;
    this.orientation = orientation;
    this.doc = new jsPDF({  // eslint-disable-line new-cap
      unit: "px",
      format: [width, height],
      orientation: orientation
    });
    this.ctx = this.doc.context2d;
  }

  getContext(): Context2d {return this.ctx;}

  save(filename: string): void {
    this.doc.save(filename);
  }


  async addFont(path: string, name: string, weight: string) : Promise<void> {
    // console.debug(`fetching ${path} for pdf`);
    await fetch(path)
      .then(r=>r.arrayBuffer())
      .then(fontData=>{
        const encoded = base64Encode(fontData);
        this.doc.addFileToVFS(path, encoded);
        this.doc.addFont(path, name, weight);
        // console.debug(`${name} ${weight} added to pdf from ${path}`);
        /*

        Hack alert!

        We want to reuse the js canvas code as much as possible,
        but the jsPdf context2d canvas emulator has trouble with
        font specifications. As a minor protection against that,
        we set the font we just loaded as the font for this document.
        That way we'll at least get *something* within our typographic
        preferences. [mark 230714 - happy bastille day!]

        */
        this.doc.setFont(name, weight);
      });
  }

  getFontList() : {[name:string]: string[]} {
    return this.doc.getFontList();
  }

  setFont(name: string, weight: string) : void {
    this.doc.setFont(name, weight);
  }

  setFontSize(size: number): void {
    this.doc.setFontSize(size);
  }

  setAlpha(opacity: number) {
    const pdf = this.doc as any;
    pdf.saveGraphicsState();
    pdf.setGState(new pdf.GState({ opacity }));
  }

  restoreAlpha(){
    this.doc.restoreGraphicsState();
  }

  getTextWidth(text: string): number {
    return this.doc.getTextWidth(text);
  }


  addCanvasImage(source: HTMLCanvasElement, x: number, y: number, maxWidth: number): { w: number; h: number } {
    if (source.width === 0) return { w: 0, h: 0 };
    const scale = maxWidth / source.width;
    const w = source.width * scale;
    const h = source.height * scale;
    this.doc.addImage(source.toDataURL("image/png"), "PNG", x, y, w, h);

    return { w, h };
  }

  fillRectWithAlpha(x: number, y: number, w: number, h: number, color: [number, number, number], opacity: number): void {
    // GState isn't in jsPDF's typings
    const pdf = this.doc as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    pdf.saveGraphicsState();
    try {
      pdf.setGState(new pdf.GState({ opacity }));
      pdf.setFillColor(color[0], color[1], color[2]);
      pdf.rect(x, y, w, h, "F");
    } finally {
      pdf.restoreGraphicsState();
    }
  }

  drawTitle(title: string, x = 0, y = 0, fontSize = PDF_FONT_SIZE.h1, fontWeight = 700) {
    this.ctx.fillStyle = UI_COLORS.title;
    this.doc.setFont("MDSystem", `${fontWeight}`);
    this.doc.setFontSize(fontSize);
    this.ctx.fillText(title, x, y);
  }

  addPage(): void {
    this.doc.addPage();
  }
}


const base64Encode = (buffer:ArrayBuffer)=>{
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode( bytes[ i ] );
  }
  return window.btoa(binary);
}


