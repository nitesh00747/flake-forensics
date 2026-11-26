using NUnit.Framework;

namespace Contoso.Shop.Tests
{
    [TestFixture]
    public class AccountTests : BaseTest
    {
        [Test]
        public void DeleteSavedAddresses()
        {
            // Deletes every saved address for the shared qa.shopper account
            ProfileApi.DeleteAllSavedAddresses("qa.shopper");
            Assert.That(ProfileApi.GetSavedAddresses("qa.shopper"), Is.Empty);
        }
    }
}
