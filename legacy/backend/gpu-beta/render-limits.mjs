// One render may reserve at most 71 credits. Monetary values in the GPU
// controller use hundredths of a credit; live enforcement is not yet mounted.
export const PER_RENDER_CREDIT_LIMIT = 71;
export const PER_RENDER_LIMIT_UNITS = PER_RENDER_CREDIT_LIMIT * 100;
