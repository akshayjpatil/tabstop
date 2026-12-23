import React from "react";

export default function Card({ a }) {
  return (
    <>
      <Img src={a} />
      <div className="card" tabindex="3"><input name="q" /></div>
    </>
  );
}
