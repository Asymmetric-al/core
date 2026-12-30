## AL-2671 Checkout payment state

| Function                                                                         | Security | EXECUTE grantees (exact)           |
| -------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `public.checkout_payment_state(text,text,uuid,uuid,boolean,uuid,uuid,uuid,text)` | DEFINER  | `postgres` (owner), `service_role` |

Migration `20270357366693_al2671_checkout_payment_state.sql` lets the checkout server read collection for one attempt on the admitted Site or donor account. The original attempt key must match along with either the intake ID or, for checkouts saved before intake IDs, the payment intent ID. For a monthly gift the payment must belong to the first invoice. The answer contains only the payment state.
