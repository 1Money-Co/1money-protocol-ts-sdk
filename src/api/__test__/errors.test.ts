import { expect } from 'chai';
import 'mocha';

import {
  assertTransactionHash,
  isLegacyWriteDisabled,
  isNativeV2NotActive,
  TransactionHashMismatchError,
  TransactionLockedError,
  TransactionOutcomeUnknownError,
  TransactionSubmissionError,
  V2_ERROR_CODES
} from '../errors';

const LOCAL = `0x${'ab'.repeat(32)}`;
const OTHER = `0x${'cd'.repeat(32)}`;

describe('v2 errors', function () {
  it('defaults to no nonce-use evidence on each submit error', function () {
    for (const error of [
      new TransactionHashMismatchError(
        LOCAL,
        OTHER
      ),
      new TransactionSubmissionError(
        422,
        {},
        'refused'
      ),
      new TransactionLockedError(LOCAL),
      new TransactionOutcomeUnknownError(LOCAL)
    ]) {
      expect(error.nonceUsed).to.equal(false);
    }
  });

  it('preserves explicit nonce-use evidence on submit errors', function () {
    const errors = [
      new TransactionSubmissionError(422, {}, 'refused', {
        nonceUsed: true
      }),
      new TransactionLockedError(LOCAL, { nonceUsed: true }),
      new TransactionOutcomeUnknownError(LOCAL, { nonceUsed: true })
    ];
    for (const error of errors) {
      expect(error.nonceUsed).to.equal(true);
    }
  });

  it('sets nonceUsed for a nonce_used settle end', function () {
    const error =
      new TransactionOutcomeUnknownError(LOCAL, {
        endReason: 'nonce_used'
      });
    expect(error.nonceUsed).to.equal(true);
  });

  it('exposes the five v2 error codes', function () {
    expect(
      Object.values(V2_ERROR_CODES)
    ).to.have.members([
      'DOMAIN_SEPARATED_SIGNATURE_NOT_ACTIVE',
      'LEGACY_NATIVE_WRITE_ENDPOINT_DISABLED',
      'UNSUPPORTED_AUTHORIZATION_TYPE',
      'DOMAIN_SEPARATED_SIGNATURE_REQUIRED',
      'RAW_TRANSACTION_ENDPOINT_REMOVED'
    ]);
  });

  describe('submission error message', function () {
    const TYPE =
      'https://developer.1moneynetwork.com/problem/chain_id_mismatch';
    const messageOf = (data: unknown) =>
      new TransactionSubmissionError(400, data, 'refused')
        .message;

    it('names the legacy error_code when the body has one', function () {
      const error = new TransactionSubmissionError(
        400,
        { type: TYPE, error_code: 'CHAIN_ID_MISMATCH' },
        'refused'
      );
      expect(error.message).to.contain(
        '(HTTP 400, CHAIN_ID_MISMATCH): refused.'
      );
      expect(error.errorCode).to.equal('CHAIN_ID_MISMATCH');
    });

    it('names the problem identifier without error_code', function () {
      const error = new TransactionSubmissionError(
        400,
        { type: TYPE, title: 'Chain id mismatch' },
        'refused'
      );
      expect(error.message).to.contain(
        '(HTTP 400, chain_id_mismatch): refused.'
      );
      expect(error.errorCode).to.equal(undefined);
    });

    it('shows only the status without error_code or problem type', function () {
      expect(messageOf({})).to.contain(
        '(HTTP 400): refused.'
      );
    });

    it('shows only the status for a type outside the node namespace', function () {
      for (const type of [
        'about:blank',
        'https://proxy.example/problem/blocked',
        'https://developer.1moneynetwork.com/problem/'
      ]) {
        expect(messageOf({ type })).to.contain(
          '(HTTP 400): refused.'
        );
      }
    });
  });

  describe('v2 surface helpers', function () {
    const NOT_ACTIVE_TYPE =
      'https://developer.1moneynetwork.com/problem/domain_separated_signature_not_active';
    const LEGACY_DISABLED_TYPE =
      'https://developer.1moneynetwork.com/problem/legacy_write_endpoint_disabled';
    const OTHER_TYPE =
      'https://developer.1moneynetwork.com/problem/insufficient_balance';
    const cases = [
      {
        helper: isNativeV2NotActive,
        status: 403,
        type: NOT_ACTIVE_TYPE,
        legacyCode:
          'DOMAIN_SEPARATED_SIGNATURE_NOT_ACTIVE'
      },
      {
        helper: isLegacyWriteDisabled,
        status: 410,
        type: LEGACY_DISABLED_TYPE,
        legacyCode:
          'LEGACY_NATIVE_WRITE_ENDPOINT_DISABLED'
      }
    ];

    for (const c of cases) {
      describe(c.helper.name, function () {
        it('is true for the node problem type without error_code', function () {
          expect(
            c.helper({
              status: c.status,
              data: { type: c.type, status: c.status }
            })
          ).to.equal(true);
        });

        it('is true on a TransactionSubmissionError with the type', function () {
          expect(
            c.helper(
              new TransactionSubmissionError(
                c.status,
                { type: c.type },
                'refused'
              )
            )
          ).to.equal(true);
        });

        it('is false for a body with only the legacy error_code', function () {
          expect(
            c.helper({
              status: c.status,
              data: { error_code: c.legacyCode }
            })
          ).to.equal(false);
        });

        it('is false for another node problem type', function () {
          expect(
            c.helper({
              status: c.status,
              data: {
                type: OTHER_TYPE,
                error_code: c.legacyCode
              }
            })
          ).to.equal(false);
        });

        it('is false for a type that only extends the URI', function () {
          expect(
            c.helper({
              data: { type: `${c.type}_x` }
            })
          ).to.equal(false);
        });

        it('is false for no error or no body', function () {
          expect(c.helper(undefined)).to.equal(false);
          expect(c.helper({})).to.equal(false);
          expect(c.helper({ data: 'x' })).to.equal(false);
        });
      });
    }
  });

  it('accepts a matching hash regardless of case', function () {
    expect(() =>
      assertTransactionHash(
        LOCAL,
        `0x${LOCAL.slice(2).toUpperCase()}`
      )
    ).to.not.throw();
  });

  it(
    'throws a submitted-flagged error on mismatch',
    function () {
      let caught: unknown;
      try {
        assertTransactionHash(LOCAL, OTHER);
      } catch (error) {
        caught = error;
      }
      expect(caught).to.be.instanceOf(
        TransactionHashMismatchError
      );
      const err =
        caught as TransactionHashMismatchError;
      expect(err.submitted).to.equal(true);
      expect(err.localHash).to.equal(LOCAL);
      expect(err.serverHash).to.equal(OTHER);
    }
  );

  // Fail-closed: a malformed serverHash must never
  // escape as a bare TypeError. The tx was already
  // admitted, so this must still surface as
  // TransactionHashMismatchError with
  // submitted === true.
  for (const bad of [
    undefined,
    null,
    12345
  ] as unknown[]) {
    it(
      `throws TransactionHashMismatchError (submitted: true) for serverHash ${String(bad)}`,
      function () {
        let caught: unknown;
        try {
          assertTransactionHash(LOCAL, bad);
        } catch (error) {
          caught = error;
        }
        expect(caught).to.be.instanceOf(
          TransactionHashMismatchError
        );
        const err =
          caught as TransactionHashMismatchError;
        expect(err.submitted).to.equal(true);
      }
    );
  }
});

describe('problem details on the write errors', function () {
  const TYPE =
    'https://developer.1moneynetwork.com/problem/insufficient_balance';
  const INSTANCE =
    'urn:uuid:0192f0c4-7d2e-7a51-9b0e-3c1d2e4f5a6b';
  const body = {
    type: TYPE,
    title: 'Insufficient balance',
    status: 422,
    instance: INSTANCE,
    action: 'fix_request',
    tx_hash: LOCAL,
    error_code: 'business_transaction_failed',
    message: 'insufficient balance'
  };

  it('exposes the parsed problem of the body on each error', function () {
    const errors = [
      new TransactionSubmissionError(422, body, 'refused', {
        action: 'fix_request',
        problemType: TYPE
      }),
      new TransactionLockedError(LOCAL, {
        status: 422,
        data: body,
        problemType: TYPE
      }),
      new TransactionOutcomeUnknownError(LOCAL, {
        status: 422,
        data: body,
        action: 'fix_request',
        problemType: TYPE
      })
    ];
    for (const err of errors) {
      expect(err.problem?.type).to.equal(TYPE);
      expect(err.problem?.instance).to.equal(INSTANCE);
      expect(err.problem?.action).to.equal('fix_request');
      expect(err.problem?.txHash).to.equal(LOCAL);
      expect(err.problem?.members).to.deep.equal({
        tx_hash: LOCAL
      });
    }
  });

  it('has no problem when the body has none', function () {
    const legacy = {
      error_code: 'business_transaction_failed',
      message: 'refused'
    };
    expect(
      new TransactionSubmissionError(422, legacy, 'refused')
        .problem
    ).to.equal(undefined);
    expect(
      new TransactionLockedError(LOCAL).problem
    ).to.equal(undefined);
    expect(
      new TransactionOutcomeUnknownError(LOCAL, {
        status: 500
      }).problem
    ).to.equal(undefined);
  });
});
