import { isAxiosError } from 'axios'

import { DonationFormData, DonationFormPaymentStatus, PaymentMode } from './types'
import { createPaymentFromConfirmationToken } from 'service/donation'
import { CampaignResponse } from 'gql/campaigns'
import { ConfirmedPaymentResponse } from 'gql/donations'
import { DonationType } from 'gql/donations.enums'
import { Stripe, StripeElements } from '@stripe/stripe-js'
import { Session } from 'next-auth'
import { stripeElementsOptions } from '../contexts/StripeElementsProvider'

/**
 * Card declines come from the API, with Stripe's explanation for the donor in the response.
 * Anything else has no message that makes sense to a donor.
 */
export function getPaymentErrorMessage(error: unknown): string | undefined {
  if (isAxiosError(error)) {
    const message = error.response?.status === 402 ? error.response.data?.message : undefined
    return typeof message === 'string' ? message : undefined
  }
  return (error as Error | undefined)?.message
}

export async function confirmStripePayment(
  elements: StripeElements,
  stripe: Stripe,
  campaign: CampaignResponse,
  values: DonationFormData,
  type: DonationType,
  session: Session | null,
): Promise<Pick<ConfirmedPaymentResponse, 'id' | 'status'>> {
  // Make sure the wallet sheets (Apple Pay, Google Pay) show the final amount
  elements.update(stripeElementsOptions(values))

  // Validate the payment form before creating anything in Stripe
  const { error: submitError } = await elements.submit()
  if (submitError) throw submitError

  const { error: tokenError, confirmationToken } = await stripe.createConfirmationToken({
    elements,
    params: {
      payment_method_data: {
        billing_details: { name: values.billingName, email: values.billingEmail },
      },
    },
  })
  if (tokenError) throw tokenError

  // The API charges the amount from this request, validated against the campaign
  const { data: payment } = await createPaymentFromConfirmationToken(
    values.mode as PaymentMode,
    {
      confirmationTokenId: confirmationToken.id,
      campaignId: campaign.id,
      amount: Math.round(values.finalAmount as number),
      type,
      isAnonymous: values.isAnonymous,
    },
    session,
  )

  if (payment.status === DonationFormPaymentStatus.REQUIRES_ACTION) {
    // e.g. 3D Secure
    const { error: actionError, paymentIntent } = await stripe.handleNextAction({
      clientSecret: payment.client_secret as string,
    })
    if (actionError) throw actionError
    if (!paymentIntent) throw new Error(`Payment ${payment.id} could not be completed`)
    return { id: paymentIntent.id, status: paymentIntent.status }
  }
  return payment
}
