"use strict";

const ICE_PRODUCTS = Object.freeze([
  Object.freeze({ typeID: 16272, name: "Heavy Water", priceKey: "iceBuyPriceHeavyWater" }),
  Object.freeze({ typeID: 16273, name: "Liquid Ozone", priceKey: "iceBuyPriceLiquidOzone" }),
  Object.freeze({ typeID: 16274, name: "Helium Isotopes", priceKey: "iceBuyPriceHeliumIsotopes" }),
  Object.freeze({ typeID: 16275, name: "Strontium Clathrates", priceKey: "iceBuyPriceStrontiumClathrates" }),
  Object.freeze({ typeID: 17887, name: "Oxygen Isotopes", priceKey: "iceBuyPriceOxygenIsotopes" }),
  Object.freeze({ typeID: 17888, name: "Nitrogen Isotopes", priceKey: "iceBuyPriceNitrogenIsotopes" }),
  Object.freeze({ typeID: 17889, name: "Hydrogen Isotopes", priceKey: "iceBuyPriceHydrogenIsotopes" }),
]);

const ICE_PRODUCT_TYPE_IDS = new Set(ICE_PRODUCTS.map((product) => product.typeID));

function pricedProducts(settings) {
  return ICE_PRODUCTS.filter((product) => settings && Number(settings[product.priceKey]) > 0)
    .map((product) => Object.freeze({ ...product, price: Number(settings[product.priceKey]) }));
}

module.exports = { ICE_PRODUCTS, ICE_PRODUCT_TYPE_IDS, pricedProducts };
