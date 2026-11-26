const { Given, When, Then } = require('@cucumber/cucumber');
const { Selector } = require('testcafe');

Given('I am logged in as a customer', async function () {
  await this.t.useRole(this.roles.customer);
});

When('I enter shipping zip {string}', async function (zip) {
  const t = this.t;
  await t.navigateTo('/checkout').typeText('#zip', zip);
});

When('I submit the order', async function () {
  const t = this.t;
  await t.click('#submit-order');
  await t.wait(3000); // give the pricing service time
  await t.click(Selector('#view-total'));
});

Then('I see the order total', async function () {
  await this.t.expect(Selector('[data-testid="order-total"]').innerText).contains('$');
});

Given('I have an item in the cart', async function () {
  await this.t.navigateTo('/cart');
});

When('I apply coupon {string}', async function (code) {
  const t = this.t;
  await t.typeText('#coupon', code);
  await t.click(Selector('button').nth(2)); // Apply is the third button
});

Then('the discount is shown', async function () {
  await this.t.expect(Selector('.discount-line').innerText).contains('-$');
});

When('I register a new customer', async function () {
  await this.api.createCustomer({ email: 'shopper.test@example.com', zip: '33101' });
});

Then('the customer is saved', async function () {
  await this.t.expect(Selector('#customer-status').innerText).eql('Saved');
});

When('I request the renewal price for subscription {string}', async function (id) {
  this.renewal = await this.api.renewalPrice(id);
});

Then('I see the renewal price', async function () {
  await this.t.expect(this.renewal.price).gt(0);
});

When('I cancel order {string}', async function (order) {
  this.refund = await this.api.cancelOrder(order);
});

Then('the refund is shown', async function () {
  await this.t.expect(this.refund.amount).eql(120);
});

Then('the region is {string}', async function (region) {
  await this.t.expect(Selector('#region').value).eql(region);
});
