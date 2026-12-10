// Usage: node scripts/set-role.js person@org.org admin|staff
// For promoting someone without editing ADMIN_EMAILS and redeploying.
import { connectDb, disconnectDb } from '../src/db.js';
import { User } from '../src/models/index.js';

const [email, role] = process.argv.slice(2);
if (!email || !['admin', 'staff'].includes(role)) {
  console.error('Usage: node scripts/set-role.js person@org.org admin|staff');
  process.exit(1);
}
await connectDb();
const user = await User.findOneAndUpdate({ email: email.toLowerCase() }, { role }, { returnDocument: 'after' });
console.log(user ? `${user.email} is now ${user.role}` : `No user ${email}: they must sign in once first.`);
await disconnectDb();
