using NUnit.Framework;
using OpenQA.Selenium;
using OpenQA.Selenium.Support.UI;

namespace Contoso.Shop.Tests
{
    [TestFixture]
    public class DashboardTests : BaseTest
    {
        [Test]
        public void Dashboard_ShowsRecentOrders()
        {
            LoginAs("qa.shopper");
            Driver.Navigate().GoToUrl(BaseUrl + "/dashboard");
            var wait = new WebDriverWait(Driver, TimeSpan.FromSeconds(20));
            var table = wait.Until(d => d.FindElement(By.Id("recent-orders")));
            Assert.That(table.FindElements(By.CssSelector("tbody tr")).Count == 3);
        }
    }
}
