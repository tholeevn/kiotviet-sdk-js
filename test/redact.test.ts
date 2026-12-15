import { beforeEach, describe, expect, it } from 'vitest';
import { redact, resetRedaction } from '../scripts/redact.js';

type R = Record<string, any>;

describe('redact', () => {
  beforeEach(() => resetRedaction());

  it('replaces personal fields', () => {
    const out = redact({
      customerName: 'Nguyen Van A',
      soldByName: 'Tran B',
      receiver: 'Le C',
      userName: 'admin1',
      givenName: 'Hoang',
      contactNumber: '0912345678',
      contactNumberEInvoice: '0987654321',
      mobilePhone: '0933333333',
      phone: '0944444444',
      email: 'real@gmail.com',
      emailEInvoice: 'e@corp.vn',
      address: '1 Le Loi',
      addressEInvoice: '2 Le Loi',
      taxCode: '0312345678',
      organization: 'Cong ty That',
      nameEInvoice: 'Ten HDDT',
      buyerNameEInvoice: 'Buyer',
      birthDate: '1990-01-01',
      comments: 'ghi chu',
      comment: 'ghi chu 2',
      passportNumber: 'B1234567',
      IdentificationNumber: '012345678901',
      bankNumberEinv: '1234567890',
      accountNumber: '9704000011112222',
      psidFacebook: '5551234',
    }) as R;
    const flat = JSON.stringify(out);
    for (const real of ['Nguyen', 'Tran B', 'Le C', 'admin1', 'Hoang', '0912345678', '0987654321', 'real@gmail', 'e@corp', 'Le Loi', '0312345678', 'Cong ty That', 'Ten HDDT', 'Buyer', '1990', 'ghi chu', 'B1234567', '012345678901', '1234567890', '9704000011112222', '5551234']) {
      expect(flat).not.toContain(real);
    }
    expect(out.customerName).toBe('<redacted>');
    expect(out.email).toMatch(/^user\d+@example\.com$/);
    expect(out.contactNumber).toMatch(/^09000000\d\d$/);
  });

  it('matches keys case-insensitively', () => {
    const out = redact({ CustomerName: 'X Y', CONTACTNUMBER: '0912345678', Email: 'a@b.vn' }) as R;
    expect(out.CustomerName).toBe('<redacted>');
    expect(out.CONTACTNUMBER).toMatch(/^09000000\d\d$/);
    expect(out.Email).toMatch(/^user\d+@example\.com$/);
  });

  it('keeps non-personal fields', () => {
    const input = {
      id: 42,
      code: 'SP001',
      name: 'Ao thun',
      basePrice: 150000,
      status: 1,
      modifiedDate: '2026-12-01T10:00:00.0000000',
      branchName: 'Chi nhanh trung tam',
    };
    expect(redact(input)).toEqual(input);
  });

  it('redacts name only on customer-like objects', () => {
    const out = redact({
      products: [{ id: 1, name: 'Ao thun' }],
      branch: { id: 2, name: 'Chi nhanh A' },
      c1: { id: 3, name: 'Khach That', contactNumber: '0912345678' },
      c2: { id: 4, name: 'Cong ty X', taxCode: '031' },
    }) as R;
    expect(out.products[0].name).toBe('Ao thun');
    expect(out.branch.name).toBe('Chi nhanh A');
    expect(out.c1.name).toBe('<redacted>');
    expect(out.c2.name).toBe('<redacted>');
    expect(out.c1.id).toBe(3);
  });

  it('maps the same phone to the same fake, different phones to different fakes', () => {
    const out = redact({
      a: { contactNumber: '0912345678' },
      b: { receiver: 'x', contactNumber: '0912345678' },
      c: { contactNumber: '0922222222' },
    }) as R;
    expect(out.a.contactNumber).toBe(out.b.contactNumber);
    expect(out.c.contactNumber).not.toBe(out.a.contactNumber);
    expect(out.a.contactNumber).toBe('0900000001');
    expect(out.c.contactNumber).toBe('0900000002');
  });

  it('maps +84 / 84 forms of one phone to the same fake', () => {
    const out = redact([{ phone: '0912345678' }, { phone: '84912345678' }, { phone: '+84 912 345 678' }]) as R[];
    expect(out[1]!.phone).toBe(out[0]!.phone);
    expect(out[2]!.phone).toBe(out[0]!.phone);
  });

  it('maps equal emails to equal fakes', () => {
    const out = redact([{ email: 'a@x.vn' }, { emailEInvoice: 'a@x.vn' }, { email: 'b@x.vn' }]) as R[];
    expect(out[0]!.email).toBe('user1@example.com');
    expect(out[1]!.emailEInvoice).toBe('user1@example.com');
    expect(out[2]!.email).toBe('user2@example.com');
  });

  it('keeps order description only when it carries an HL test reference', () => {
    const out = redact([
      { description: '[HL:HLTEST-123-1] thu' },
      { description: 'Giao cho anh Nam 0912345678' },
    ]) as R[];
    expect(out[0]!.description).toBe('[HL:HLTEST-123-1] thu');
    expect(out[1]!.description).toBe('<redacted>');
  });

  it('redacts token, secret and authorization keys', () => {
    const out = redact({ access_token: 'abc', client_secret: 's', Authorization: 'Bearer abc', refreshToken: 't', expires_in: 86400 }) as R;
    expect(out.access_token).toBe('<redacted>');
    expect(out.client_secret).toBe('<redacted>');
    expect(out.Authorization).toBe('<redacted>');
    expect(out.refreshToken).toBe('<redacted>');
    expect(out.expires_in).toBe(86400);
  });

  it('sweeps embedded phones and emails out of free text', () => {
    const out = redact({ message: 'Khach 0912345678 mail me@x.vn loi' }) as R;
    expect(out.message).not.toContain('0912345678');
    expect(out.message).not.toContain('me@x.vn');
  });

  it('recurses through nested arrays and objects, leaves null alone', () => {
    const out = redact({ data: [{ customer: { contactNumber: '0912345678', email: null } }] }) as R;
    expect(out.data[0].customer.contactNumber).toMatch(/^09000000\d\d$/);
    expect(out.data[0].customer.email).toBeNull();
  });

  it('treats an object with customer-only fields as a customer even without phone or tax code', () => {
    const out = redact({
      customer: { id: 1, code: 'KH001', name: 'Nguyen Van A', gender: true },
      product: { id: 2, code: 'SP001', name: 'Ao thun', basePrice: 150000 },
    }) as R;
    expect(JSON.stringify(out)).not.toContain('Nguyen Van A');
    expect(out.customer.code).toBe('KH001');
    expect(out.product.name).toBe('Ao thun');
  });

  it('redacts note, locationName, wardName and bankAccount', () => {
    const out = redact({ note: 'giao nhanh', locationName: 'Ha Noi - Quan 1', wardName: 'Phuong Ben Nghe', bankAccount: '0011223344' }) as R;
    const flat = JSON.stringify(out);
    for (const real of ['giao nhanh', 'Ha Noi', 'Ben Nghe', '0011223344']) expect(flat).not.toContain(real);
  });
});
