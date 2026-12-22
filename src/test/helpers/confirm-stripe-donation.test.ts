import { AxiosError, AxiosResponse } from 'axios'
import { Stripe, StripeElements } from '@stripe/stripe-js'
import { Session } from 'next-auth'

import {
  confirmStripePayment,
  getPaymentErrorMessage,
} from 'components/client/donation-flow/helpers/confirmStripeDonation'
import { DonationFormData, PaymentMode } from 'components/client/donation-flow/helpers/types'
import { CampaignResponse } from 'gql/campaigns'
import { DonationType } from 'gql/donations.enums'
import { apiClient } from 'service/apiClient'

jest.mock('service/apiClient', () => ({ apiClient: { post: jest.fn() } }))
jest.mock('components/client/donation-flow/contexts/StripeElementsProvider', () => ({
  stripeElementsOptions: jest.fn(() => ({})),
}))

const post = apiClient.post as jest.Mock
const elements = { update: jest.fn(), submit: jest.fn() }
const stripe = { createConfirmationToken: jest.fn(), handleNextAction: jest.fn() }
const session = { accessToken: 'token' } as unknown as Session

const confirm = (mode: PaymentMode, currentSession: Session | null = session) =>
  confirmStripePayment(
    elements as unknown as StripeElements,
    stripe as unknown as Stripe,
    { id: 'campaign-id' } as CampaignResponse,
    { mode, finalAmount: 2000, isAnonymous: false } as DonationFormData,
    DonationType.donation,
    currentSession,
  )

const apiError = (status: number, message: unknown) =>
  new AxiosError('Request failed', undefined, undefined, undefined, {
    status,
    data: { message },
  } as AxiosResponse)

describe('confirmStripePayment', () => {
  beforeEach(() => {
    jest.resetAllMocks()
    elements.submit.mockResolvedValue({})
    stripe.createConfirmationToken.mockResolvedValue({ confirmationToken: { id: 'ctoken_1' } })
    post.mockResolvedValue({ data: { id: 'pi_1', status: 'succeeded', client_secret: 'secret' } })
  })

  it.each([
    ['one-time', '/stripe/payment-intent/confirmation-token'],
    ['subscription', '/stripe/subscription/confirmation-token'],
  ] as const)('sends a %s donation to %s as the logged in user', async (mode, url) => {
    await expect(confirm(mode)).resolves.toMatchObject({ id: 'pi_1', status: 'succeeded' })

    expect(post).toHaveBeenCalledWith(
      url,
      {
        confirmationTokenId: 'ctoken_1',
        campaignId: 'campaign-id',
        amount: 2000,
        type: DonationType.donation,
        isAnonymous: false,
      },
      { headers: { Authorization: 'Bearer token' } },
    )
  })

  it('does not send an authorization header for guests', async () => {
    await confirm('one-time', null)

    expect(post.mock.calls[0][2]?.headers?.Authorization).toBeUndefined()
  })

  it('does not call the API when the payment form is invalid', async () => {
    elements.submit.mockResolvedValue({ error: { message: 'Incomplete card' } })

    await expect(confirm('one-time')).rejects.toEqual({ message: 'Incomplete card' })
    expect(post).not.toHaveBeenCalled()
  })

  it('completes 3D Secure when the payment requires it', async () => {
    post.mockResolvedValue({
      data: { id: 'pi_1', status: 'requires_action', client_secret: 'secret' },
    })
    stripe.handleNextAction.mockResolvedValue({
      paymentIntent: { id: 'pi_1', status: 'succeeded' },
    })

    await expect(confirm('subscription')).resolves.toEqual({ id: 'pi_1', status: 'succeeded' })
    expect(stripe.handleNextAction).toHaveBeenCalledWith({ clientSecret: 'secret' })
  })
})

describe('getPaymentErrorMessage', () => {
  it('shows why the card was declined', () => {
    expect(getPaymentErrorMessage(apiError(402, 'Your card was declined.'))).toBe(
      'Your card was declined.',
    )
  })

  it('shows Stripe.js errors', () => {
    expect(getPaymentErrorMessage({ message: 'Incomplete card' })).toBe('Incomplete card')
  })

  it('has no message for other API errors', () => {
    expect(getPaymentErrorMessage(apiError(500, 'Internal server error'))).toBeUndefined()
    expect(getPaymentErrorMessage(apiError(400, [{ property: 'amount' }]))).toBeUndefined()
  })
})
