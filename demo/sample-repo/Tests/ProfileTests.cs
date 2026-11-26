using NUnit.Framework;
using OpenQA.Selenium;

namespace Contoso.Shop.Tests
{
    [TestFixture]
    public class ProfileTests : BaseTest
    {
        [Test]
        public void UpdateAddress_Persists()
        {
            // Relies on the seeded saved address for qa.shopper
            Driver.Navigate().GoToUrl(BaseUrl + "/profile/addresses");
            Driver.FindElement(By.CssSelector("[data-testid='edit-address']")).Click();
            Driver.FindElement(By.Id("line1")).Clear();
            Driver.FindElement(By.Id("line1")).SendKeys("221B Baker Street");
            Driver.FindElement(By.Id("save")).Click();

            var saved = ProfileApi.GetSavedAddress("qa.shopper");
            Assert.That(saved?.Line1, Is.EqualTo("221B Baker Street"));
        }
    }
}
