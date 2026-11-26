using NUnit.Framework;
using Contoso.Shop.Tests.Support;

namespace Contoso.Shop.Tests
{
    [TestFixture, Parallelizable(ParallelScope.All)]
    public class RegistrationTests : BaseTest
    {
        [Test]
        public void CreateAccount_NewCustomer()
        {
            var customer = new Customer
            {
                FirstName = "Test",
                LastName = "Shopper",
                Email = "shopper.test@example.com",
                Zip = "33101"
            };
            CustomerApi.Create(customer);

            var account = AccountApi.Open(customer, newsletter: false);
            Assert.That(account.Id, Is.GreaterThan(0));
        }
    }
}
