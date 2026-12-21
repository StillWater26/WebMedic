import React from "react";
import { createRoot } from "react-dom/client";
import "./style.css";
const path = location.pathname;
const items = ["Moss journal", "Indigo journal"];
const product =
  Number(new URLSearchParams(location.search).get("id")) === 1 ? 1 : 0;
const saved = localStorage.getItem("cart");
function Shop() {
  const [chat, setChat] = React.useState(false);
  return (
    <main>
      <header>
        <a href="/">FIELD NOTES</a>
        <a href="/cart">Cart</a>
      </header>
      {path === "/" && (
        <>
          <h1>Paper goods</h1>
          {items.map((name, id) => (
            <article key={name}>
              <h2>{name}</h2>
              <a href={"/product?id=" + id}>View product</a>
            </article>
          ))}
        </>
      )}
      {path === "/product" && (
        <>
          <h1>{items[product]}</h1>
          <p>96 dotted pages · ₹240</p>
          <button
            onClick={() => {
              localStorage.setItem("cart", items[product]);
              location.assign("/cart");
            }}
          >
            Add to cart
          </button>
        </>
      )}
      {path === "/cart" && (
        <>
          <h1>Your cart</h1>
          <p>{saved ? saved + " · ₹240" : "Empty"}</p>
          {saved && (
            <button id="checkout" onClick={() => location.assign("/checkout")}>
              Checkout
            </button>
          )}
        </>
      )}
      {path === "/checkout" && <h1>Checkout preview</h1>}
      {chat && <aside>How can we help?</aside>}
      <button id="chat" aria-expanded={chat} onClick={() => setChat(!chat)}>
        Chat
      </button>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Shop />);
