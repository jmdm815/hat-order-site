import type { Metadata } from "next";
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import CheckoutForm from "@/components/shop/CheckoutForm";

export const metadata: Metadata = { title: "Checkout | JM Digital Media", robots: { index: false } };

export default function CheckoutPage() {
  return (
    <>
      <Header />
      <main id="top" className="section co-page">
        <div className="wrap">
          <h1 className="display co-title">Checkout</h1>
          <CheckoutForm />
        </div>
      </main>
      <Footer />
    </>
  );
}
