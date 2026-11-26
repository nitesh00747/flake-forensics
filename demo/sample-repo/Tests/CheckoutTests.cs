using NUnit.Framework;
using OpenQA.Selenium;

namespace Contoso.Shop.Tests
{
    [TestFixture]
    public class CheckoutTests : BaseTest
    {
        [Test]
        public void ApplyCoupon_DiscountShown()
        {
            Driver.Navigate().GoToUrl(BaseUrl + "/cart");
            Driver.FindElement(By.Id("coupon-code")).SendKeys("SAVE10");

            // Apply button is the 2nd button in the 3rd block of the cart
            Driver.FindElement(By.XPath("//div[3]/button[2]")).Click();

            var discount = Driver.FindElement(By.CssSelector(".discount-line"));
            Assert.That(discount.Text, Does.Contain("-$12.00"));
        }
    }
}
