import type { Metadata } from "next";
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import { DtfDesignerProvider, OpenDesignerButton } from "@/components/DtfDesigner";
import { dtf, money, shop, toCents } from "@/shop/pricing";

export const metadata: Metadata = {
  title: "DTF Transfers and Gang Sheets | JM Digital Media",
  description:
    "Full-color DTF transfers printed on 24-inch film in Rosenberg, TX. Build a gang sheet online or upload your own, from 24 × 24 in to 24 × 192 in.",
};

export default function DtfPage() {
  const from = dtf.sizes[0];
  return (
    <DtfDesignerProvider>
      <Header />
      <main id="top">
        <section className="dtf-hero">
          <div className="wrap dtf-hero-grid">
            <div>
              <h1 className="display">DTF transfers</h1>
              <p className="lede">
                Full-color heat transfers printed on 24-inch film in our Rosenberg shop. Build a gang sheet right here, or upload one that&apos;s ready
                to print. Sheets start at {money(toCents(from.price))} for 24 × {from.lengthIn} in.
              </p>
              <div className="dtf-ctas">
                <OpenDesignerButton mode="build" className="btn btn-red">
                  Build a gang sheet
                </OpenDesignerButton>
                <OpenDesignerButton mode="upload" className="btn btn-line">
                  Upload your gang sheet
                </OpenDesignerButton>
              </div>
              <p className="dtf-hero-note">Hot or cold peel. Orders ship or are ready to pick up in 3 to 5 business days.</p>
            </div>
            <figure className="dtf-hero-art" aria-hidden="true">
              <div className="sheet-demo">
                <span className="d1" />
                <span className="d2" />
                <span className="d3" />
                <span className="d4" />
                <span className="d5" />
                <span className="d6" />
                <em>24&quot;</em>
              </div>
            </figure>
          </div>
        </section>
        <hr className="stitch" />

        <section className="section dtf-sizes" aria-labelledby="sizes-h">
          <div className="wrap dtf-two">
            <div>
              <h2 id="sizes-h" className="display">
                Sheet sizes
              </h2>
              <p className="lede">Every sheet is 24 inches wide. Pick the length you need, or let the designer pick the smallest one your art fits on.</p>
            </div>
            <table className="size-table">
              <thead>
                <tr>
                  <th scope="col">Size</th>
                  <th scope="col">Price</th>
                </tr>
              </thead>
              <tbody>
                {dtf.sizes.map((s) => (
                  <tr key={s.lengthIn}>
                    <td>24 × {s.lengthIn} in</td>
                    <td>{money(toCents(s.price))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="section dtf-steps" aria-labelledby="how-h">
          <div className="wrap">
            <h2 id="how-h" className="display">
              How it works
            </h2>
            <ol className="dtf-step-list">
              <li>
                <h3>Add your art</h3>
                <p>Upload your logos and designs, set the width and how many you need, and the designer arranges them on the sheet. Or upload a sheet you built yourself.</p>
              </li>
              <li>
                <h3>Check the quality</h3>
                <p>
                  Every design shows its print resolution. Switch the background to black or a shirt color to catch white edges or boxes you might have
                  missed.
                </p>
              </li>
              <li>
                <h3>Check out</h3>
                <p>
                  Choose shipping ({money(toCents(dtf.shippingPerOrder))} per order) or pickup in Rosenberg, then pay on Square&apos;s secure checkout. We print
                  from the 300 PPI file the designer saves with your order.
                </p>
              </li>
            </ol>
          </div>
        </section>

        <section className="section dtf-info" aria-labelledby="files-h">
          <div className="wrap dtf-two">
            <div className="info-card">
              <h2 id="files-h">Getting files right</h2>
              <ul>
                <li>
                  <b>300 PPI is best.</b> Don&apos;t go under 200 PPI or the print will look soft. A full 24-inch-wide sheet should be 7,200 pixels wide.
                </li>
                <li>
                  <b>Use a transparent PNG.</b> Anything that isn&apos;t transparent prints, including white boxes behind a logo.
                </li>
                <li>
                  <b>Check it on black.</b> Faint white halos and leftover backgrounds are easy to miss on a white screen.
                </li>
                <li>
                  <b>Vector files</b> (SVG) print sharp at any size.
                </li>
              </ul>
            </div>
            <div className="info-card">
              <h2>Pressing your transfers</h2>
              <ul>
                <li>
                  <b>Temperature:</b> 250–320°F. About 280°F for cotton and blends; go lower for polyester, nylon and spandex.
                </li>
                <li>
                  <b>Pressure:</b> medium to high; higher is better.
                </li>
                <li>
                  <b>Peel:</b> hot or cold.
                </li>
                <li>
                  <b>Test first</b> on canvas totes, koozies and other unusual items, and order a few extra prints for testing.
                </li>
              </ul>
            </div>
          </div>
        </section>

        <section className="section dtf-cta on-light">
          <div className="wrap">
            <h2 className="display">Ready when you are</h2>
            <p className="lede">{shop.pickup.note}</p>
            <div className="dtf-ctas">
              <OpenDesignerButton mode="build" className="btn btn-red">
                Build a gang sheet
              </OpenDesignerButton>
              <OpenDesignerButton mode="upload" className="btn btn-line">
                Upload your gang sheet
              </OpenDesignerButton>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </DtfDesignerProvider>
  );
}
