using NUnit.Framework;
using OpenQA.Selenium;
using OpenQA.Selenium.Support.UI;

namespace Contoso.Shop.Tests
{
    [TestFixture]
    public class LoginTests : BaseTest
    {
        [Test]
        public void Login_WithValidUser_ShowsDashboard()
        {
            Driver.Navigate().GoToUrl(BaseUrl + "/login");
            Driver.FindElement(By.Id("username")).SendKeys("qa.shopper");
            Driver.FindElement(By.Id("password")).SendKeys(Secrets.Password);
            Driver.FindElement(By.Id("login")).Click();

            Thread.Sleep(3000); // give the dashboard time to load

            var wait = new WebDriverWait(Driver, TimeSpan.FromSeconds(30));
            var summary = wait.Until(d => d.FindElement(By.CssSelector("[data-testid='order-summary']")));
            Assert.That(summary.Displayed, Is.True);
        }

        [Test]
        public void Login_InvalidPassword_ShowsError()
        {
            Driver.Navigate().GoToUrl(BaseUrl + "/login");
            Driver.FindElement(By.Id("username")).SendKeys("qa.shopper");
            Driver.FindElement(By.Id("password")).SendKeys("wrong");
            Driver.FindElement(By.Id("login")).Click();
            Assert.That(Driver.FindElement(By.Id("login-error")).Text, Does.Contain("Invalid"));
        }
    }
}
