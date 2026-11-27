const { aiReply } = require('../src/utils/companion');

describe('aiReply', () => {
  it('routes keywords to helpful replies', () => {
    expect(aiReply('when is the aarti?')).toMatch(/aarti/i);
    expect(aiReply('my payment is due')).toMatch(/installment|payment/i);
    expect(aiReply('I need a doctor')).toMatch(/doctor|medicine/i);
    expect(aiReply('radhe radhe')).toMatch(/help/i);
  });
  it('has a sensible fallback', () => {
    expect(aiReply('xyz random')).toMatch(/Companion/);
  });
});
